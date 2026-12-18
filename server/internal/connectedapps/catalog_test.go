package connectedapps

import "testing"

func TestCuratedAppsHaveNames(t *testing.T) {
	for _, app := range curatedApps {
		if app.Name == "" {
			t.Errorf("curated app %q has no name", app.Slug)
		}
	}
}

func TestAppLabel(t *testing.T) {
	for slug, want := range map[string]string{
		"posthog":        "PostHog",
		"GoogleCalendar": "Google Calendar",
		"hubspot":        "HubSpot",
		"some_app":       "Some App",
	} {
		if got := appLabel(slug); got != want {
			t.Errorf("appLabel(%q) = %q, want %q", slug, got, want)
		}
	}
}

func TestCatalogExcludesRetiredChannels(t *testing.T) {
	for _, slug := range []string{"Slack", " telegram ", "wecom", "dingtalk"} {
		for _, mode := range []string{CatalogAll, CatalogCurated, CatalogCustom} {
			catalog := Catalog{Mode: mode, Allowed: []string{slug, "feishu"}}
			if catalog.Allows(slug) || !catalog.Allows("feishu") {
				t.Errorf("unexpected availability of %q or Feishu in %s", slug, mode)
			}
		}
	}
}
