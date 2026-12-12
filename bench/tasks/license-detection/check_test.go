package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBenchDetectLicense(t *testing.T) {
	dir := filepath.Join(os.Getenv("BENCH_TASK_DIR"), "licenses")
	cases := map[string]string{
		"mit-jwt-go.txt":             "MIT",
		"mit-fatih-color.txt":        "MIT",
		"bsd3-x-mod.txt":             "BSD-3-Clause",
		"bsd2-gorilla-websocket.txt": "BSD-2-Clause",
		"apache2-yaml-v2.txt":        "Apache-2.0",
		"isc-go-spew.txt":            "ISC",
		"mpl2-golang-lru.txt":        "MPL-2.0",
	}
	for file, want := range cases {
		content, err := os.ReadFile(filepath.Join(dir, file))
		if err != nil {
			t.Fatal(err)
		}
		// Map iteration order is random per call, so a single call can pass by luck.
		for range 50 {
			if got := detectLicenseFromContent(string(content)); got != want {
				t.Errorf("%s: got %q, want %q", file, got, want)
				break
			}
		}
	}
	if got := detectLicenseFromContent("All rights reserved."); got != unknownLicense {
		t.Errorf("proprietary text: got %q, want %q", got, unknownLicense)
	}
}
