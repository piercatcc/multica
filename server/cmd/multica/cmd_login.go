package main

import (
	"context"
	"fmt"
	"os"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/cli"
)

var loginCmd = &cobra.Command{
	Use:   "login",
	Short: "Authenticate and select the personal workspace",
	Long:  "Sign in with explicit authorization, then store the personal workspace for this profile.",
	// Up to one positional is accepted so `--token mul_...`
	// (space form) can recover the token in runAuthLogin even though pflag
	// won't bind it.
	Args: cobra.MaximumNArgs(1),
	RunE: runLogin,
}

// tokenPromptSentinel is the value pflag assigns to `--token` when the flag
// is supplied without an explicit value. runAuthLoginToken treats it as
// "prompt me interactively", preserving the legacy `multica login --token`
// no-value form alongside the documented `--token mul_...`
// value form.
//
// The sentinel must be printable: pflag renders NoOptDefVal verbatim in help
// output ("--token string[=\"prompt\"]") and uses "\x00" internally as its
// column-alignment marker, so a NUL-prefixed sentinel corrupts `login -h`.
// Colliding with a user literally typing `--token prompt` is harmless — that
// string is never a valid PAT, and prompting is a reasonable response.
const tokenPromptSentinel = "prompt"

func init() {
	// No backticks in the usage string: pflag's UnquoteUsage treats the first
	// backquoted segment as the flag's value placeholder in help output.
	loginCmd.Flags().String("token", "", "Authenticate using a personal access token (mul_...). Pass --token mul_... to supply it inline, or --token alone to be prompted interactively.")
	// NoOptDefVal lets `--token` (no value) keep its old prompt-mode behavior
	// while `--token mul_...` and the `=value` form
	// consume the value normally.
	loginCmd.Flags().Lookup("token").NoOptDefVal = tokenPromptSentinel
	loginCmd.Flags().String(callbackHostFlag, "", callbackHostFlagHelp)
	addRemoteLoginFlag(loginCmd)
}

func runLogin(cmd *cobra.Command, args []string) error {
	if err := requireHumanLocalCommand("login"); err != nil {
		return err
	}
	// Run the standard auth login flow.
	if err := runAuthLogin(cmd, args); err != nil {
		return err
	}

	if err := selectPersonalWorkspace(cmd); err != nil {
		return fmt.Errorf("configure personal workspace: %w", err)
	}

	fmt.Fprintf(os.Stderr, "\n→ Run 'multica daemon start' to start your local agent runtime.\n")
	return nil
}

func selectPersonalWorkspace(cmd *cobra.Command) error {
	// runLogin has already passed the human/local command guard and saved the
	// newly authenticated profile. Read that exact profile here rather than the
	// general task-safe resolvers, which intentionally fail closed on a lone
	// MULTICA_DAEMON_PORT signal.
	profile := resolveProfile(cmd)
	cfg, err := cli.LoadCLIConfigForProfile(profile)
	if err != nil {
		return err
	}
	if cfg.Token == "" {
		return fmt.Errorf("not authenticated")
	}
	if cfg.ServerURL == "" {
		return fmt.Errorf("server URL not configured")
	}

	client := cli.NewAPIClient(normalizeAPIBaseURL(cfg.ServerURL), "", cfg.Token)
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	var workspaces []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if err := client.GetJSON(ctx, "/api/workspaces", &workspaces); err != nil {
		return fmt.Errorf("list workspaces: %w", err)
	}

	if len(workspaces) != 1 || workspaces[0].ID == "" {
		return fmt.Errorf("expected one personal workspace, got %d", len(workspaces))
	}
	cfg.WorkspaceID = workspaces[0].ID
	if err := cli.SaveCLIConfigForProfile(cfg, profile); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "\nWorkspace: %s (%s)\n", workspaces[0].Name, cfg.WorkspaceID)
	return nil
}
