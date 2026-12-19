package localfolder

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/cli"
)

// ExistingDaemonID reads the machine identity without provisioning or migrating it.
func ExistingDaemonID() string {
	dir, err := cli.ProfileDir("")
	if err != nil {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(dir, "daemon.id"))
	if err != nil {
		return ""
	}
	id := strings.TrimSpace(string(data))
	if _, err := uuid.Parse(id); err != nil {
		return ""
	}
	return id
}
