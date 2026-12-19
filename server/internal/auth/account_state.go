package auth

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// AccountDeletedError is the client-facing message for a credential whose
	// account has been deleted (MUL-10578).
	AccountDeletedError = "account deleted"
	// AccountDeletedCode is the machine-readable `code` sent with it. The
	// response is a 401, so clients end the session.
	AccountDeletedCode = "account_deleted"
	// AccountDeletedBody is the JSON error body carrying both.
	AccountDeletedBody = `{"error":"` + AccountDeletedError + `","code":"` + AccountDeletedCode + `"}`
)

var ErrAccountDeleted = errors.New(AccountDeletedError)

// AccountDeletedLoader reports whether the account has been deleted. An
// account that does not exist is not an error and reads as live, like every
// other credential check that resolves a user id.
type AccountDeletedLoader func(ctx context.Context, userID string) (bool, error)

const accountLiveTTL = time.Minute

// AccountStates answers "has this account been deleted?" for every
// authenticated request, so a session token or any other credential minted
// before a deletion stops working everywhere at once.
//
// A nil *AccountStates treats every account as live.
type AccountStates struct {
	load AccountDeletedLoader
	now  func() time.Time

	deleted sync.Map // userID -> struct{}
	live    sync.Map // userID -> time.Time (expiry)
}

func NewAccountStates(load AccountDeletedLoader) *AccountStates {
	if load == nil {
		return nil
	}
	return &AccountStates{load: load, now: time.Now}
}

func normalizeAccountUserID(userID string) string {
	return strings.ToLower(strings.TrimSpace(userID))
}

// IsDeleted reports whether the account has been deleted. An error means the
// answer is unknown and the caller must refuse the request rather than guess.
func (a *AccountStates) IsDeleted(ctx context.Context, userID string) (bool, error) {
	userID = normalizeAccountUserID(userID)
	if a == nil || userID == "" {
		return false, nil
	}
	if _, ok := a.deleted.Load(userID); ok {
		return true, nil
	}
	if expiry, ok := a.live.Load(userID); ok && a.now().Before(expiry.(time.Time)) {
		return false, nil
	}
	deleted, err := a.load(ctx, userID)
	if err != nil {
		return false, err
	}
	if deleted {
		a.deleted.Store(userID, struct{}{})
		return true, nil
	}
	a.live.Store(userID, a.now().Add(accountLiveTTL))
	return false, nil
}

// MarkDeleted records a deletion that has just committed, so every node
// refuses the account on its next request. Call it after the commit.
func (a *AccountStates) MarkDeleted(ctx context.Context, userID string) {
	userID = normalizeAccountUserID(userID)
	if a == nil || userID == "" {
		return
	}
	a.deleted.Store(userID, struct{}{})
	a.live.Delete(userID)
}

var activeAccountStates atomic.Pointer[AccountStates]

// SetAccountStates installs the process-wide account state check. Passing nil
// disables it (every account reads as live).
func SetAccountStates(a *AccountStates) {
	activeAccountStates.Store(a)
}

// ActiveAccountStates returns the installed account state check, or nil.
func ActiveAccountStates() *AccountStates {
	return activeAccountStates.Load()
}

// CheckAccountNotDeleted returns ErrAccountDeleted for a deleted account, a
// lookup error when the state is unknown, or nil.
func CheckAccountNotDeleted(ctx context.Context, userID string) error {
	deleted, err := activeAccountStates.Load().IsDeleted(ctx, userID)
	if err != nil {
		return err
	}
	if deleted {
		return ErrAccountDeleted
	}
	return nil
}
