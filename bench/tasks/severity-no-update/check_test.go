package main

import "testing"

func TestBenchUpdateSeverity(t *testing.T) {
	cases := []struct{ current, latest, want string }{
		{"v1.2.3", "v1.2.3", ""},
		{"v3.2.0+incompatible", "v3.2.0+incompatible", ""},
		{"v1.2.3", "v2.0.0", "major"},
		{"v0.3.0", "v0.45.0", "minor"},
		{"v1.9.0", "v1.10.0", "minor"},
		{"v1.2.3", "v1.2.4", "patch"},
	}
	for _, c := range cases {
		if got := getUpdateSeverity(c.current, c.latest); got != c.want {
			t.Errorf("getUpdateSeverity(%q, %q) = %q, want %q", c.current, c.latest, got, c.want)
		}
	}
}
