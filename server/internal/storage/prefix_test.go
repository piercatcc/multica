package storage

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"testing"
)

func newTestLocalStorage(t *testing.T) (*LocalStorage, string) {
	t.Helper()
	dir := t.TempDir()
	return &LocalStorage{uploadDir: dir}, dir
}

func listAllKeys(t *testing.T, store PrefixStorage, prefix string) []string {
	t.Helper()
	var keys []string
	if err := store.ListObjects(context.Background(), prefix, func(page []ObjectInfo) error {
		for _, obj := range page {
			keys = append(keys, obj.Key)
		}
		return nil
	}); err != nil {
		t.Fatalf("ListObjects(%q): %v", prefix, err)
	}
	sort.Strings(keys)
	return keys
}

func TestDeletePrefixRefusesOpenEndedPrefix(t *testing.T) {
	store, _ := newTestLocalStorage(t)
	for _, prefix := range []string{"", "/", "workspaces/abc"} {
		if _, err := DeletePrefix(context.Background(), store, prefix); err == nil {
			t.Errorf("DeletePrefix(%q) succeeded, want refusal", prefix)
		}
	}
}

func TestLocalStorageDeletePrefixRemovesOnlyThatWorkspace(t *testing.T) {
	ctx := context.Background()
	store, dir := newTestLocalStorage(t)
	const target = "11111111-1111-1111-1111-111111111111"
	// Shares the target's leading characters: a prefix without its trailing
	// slash would match it.
	const sibling = "11111111-1111-1111-1111-1111111111112"
	targetKeys := []string{
		"workspaces/" + target + "/a.png",
		"workspaces/" + target + "/a.png.thumb",
		"workspaces/" + target + "/source-context/b.txt",
		"workspaces/" + target + "/lark/inst/c",
	}
	keepKeys := []string{
		"workspaces/" + sibling + "/d.png",
		"users/u1/avatar.png",
	}
	for _, key := range append(append([]string{}, targetKeys...), keepKeys...) {
		if _, err := store.Upload(ctx, key, []byte("x"), "image/png", "f.png"); err != nil {
			t.Fatalf("upload %s: %v", key, err)
		}
	}

	deleted, err := DeletePrefix(ctx, store, WorkspacePrefix(target))
	if err != nil {
		t.Fatalf("DeletePrefix: %v", err)
	}
	// Each upload also wrote a .meta.json sidecar; the listing covers them.
	if deleted != 2*len(targetKeys) {
		t.Errorf("deleted = %d, want %d", deleted, 2*len(targetKeys))
	}
	if got := listAllKeys(t, store, WorkspacePrefix(target)); len(got) != 0 {
		t.Errorf("objects left under target: %v", got)
	}
	if _, err := os.Stat(filepath.Join(dir, "workspaces", target)); !os.IsNotExist(err) {
		t.Errorf("target directory still exists: %v", err)
	}
	for _, key := range keepKeys {
		if _, err := os.Stat(filepath.Join(dir, key)); err != nil {
			t.Errorf("%s was removed: %v", key, err)
		}
	}
}

func TestLocalStorageDeletePrefixPagesLargePrefix(t *testing.T) {
	ctx := context.Background()
	store, dir := newTestLocalStorage(t)
	prefix := WorkspacePrefix("22222222-2222-2222-2222-222222222222")
	total := deleteBatchSize + 5
	if err := os.MkdirAll(filepath.Join(dir, prefix), 0o755); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < total; i++ {
		if err := os.WriteFile(filepath.Join(dir, prefix, strconv.Itoa(i)), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	pages := 0
	if err := store.ListObjects(ctx, prefix, func(page []ObjectInfo) error {
		pages++
		if len(page) > deleteBatchSize {
			t.Errorf("page of %d objects exceeds %d", len(page), deleteBatchSize)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if pages != 2 {
		t.Errorf("pages = %d, want 2", pages)
	}
	deleted, err := DeletePrefix(ctx, store, prefix)
	if err != nil || deleted != total {
		t.Fatalf("DeletePrefix = %d, %v; want %d", deleted, err, total)
	}
}
