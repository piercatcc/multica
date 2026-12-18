package textedit

import (
	"testing"
)

func TestApplyTextEdits(t *testing.T) {
	cases := []struct {
		name    string
		text    string
		edits   []TextEdit
		want    string
		failure *EditFailure
	}{
		{"single", "Status: draft", []TextEdit{{OldText: "draft", NewText: "approved"}}, "Status: approved", nil},
		{"sequential", "a b", []TextEdit{{OldText: "a", NewText: "c"}, {OldText: "c b", NewText: "done"}}, "done", nil},
		{"replace all", "x x x", []TextEdit{{OldText: "x", NewText: "y", ReplaceAll: true}}, "y y y", nil},
		{"not found", "abc", []TextEdit{{OldText: "zzz", NewText: "y"}}, "", &EditFailure{Reason: "not_found"}},
		{"ambiguous", "x x", []TextEdit{{OldText: "x", NewText: "y"}}, "", &EditFailure{Reason: "ambiguous", Matches: 2}},
		{"empty", "abc", []TextEdit{{OldText: "a", NewText: "b"}, {OldText: "", NewText: "y"}}, "", &EditFailure{Reason: "empty", Index: 1}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, failure := ApplyTextEdits(tc.text, tc.edits, 1<<20)
			if (failure == nil) != (tc.failure == nil) || (failure != nil && *failure != *tc.failure) {
				t.Fatalf("failure = %+v, want %+v", failure, tc.failure)
			}
			if got != tc.want {
				t.Fatalf("text = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestApplyTextEditsStopsAtTheLimit(t *testing.T) {
	cases := []struct {
		name    string
		text    string
		edits   []TextEdit
		want    string
		failure *EditFailure
	}{
		{"up to the limit", "ab", []TextEdit{{OldText: "a", NewText: "aaaaaaaaa"}}, "aaaaaaaaab", nil},
		{"over the limit", "ab", []TextEdit{{OldText: "b", NewText: "bb"}, {OldText: "a", NewText: "aaaaaaaaaa"}}, "", &EditFailure{Reason: "too_large", Index: 1}},
		{"replace all over the limit", "xxxx", []TextEdit{{OldText: "x", NewText: "xxx", ReplaceAll: true}}, "", &EditFailure{Reason: "too_large"}},
		{"shrinking from over the limit", "aaaaaaaaaaaa", []TextEdit{{OldText: "aaaaaaaaaaaa", NewText: "b"}}, "b", nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, failure := ApplyTextEdits(tc.text, tc.edits, 10)
			if (failure == nil) != (tc.failure == nil) || (failure != nil && *failure != *tc.failure) {
				t.Fatalf("failure = %+v, want %+v", failure, tc.failure)
			}
			if got != tc.want {
				t.Fatalf("text = %q, want %q", got, tc.want)
			}
		})
	}
}
