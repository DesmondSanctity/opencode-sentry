package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestBenchCheckVulnerability(t *testing.T) {
	reply := func(status int, body string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var req osvRequest
			if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&req) != nil ||
				req.Package.Name != "github.com/dgrijalva/jwt-go" || req.Package.Ecosystem != "Go" ||
				req.Version != "v3.2.0+incompatible" {
				http.Error(w, "unexpected request", http.StatusBadRequest)
				return
			}
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
		}))
	}
	check := func(server *httptest.Server) ([]string, error) {
		defer server.Close()
		return checkVulnerability(server.Client(), server.URL, "github.com/dgrijalva/jwt-go", "v3.2.0+incompatible")
	}

	ids, err := check(reply(http.StatusOK, `{"vulns": [
		{"id": "GO-2020-0017", "aliases": ["GHSA-w73w-5m7g-f7qc", "CVE-2020-26160"]},
		{"id": "GO-2099-0001", "aliases": ["GHSA-aaaa-bbbb-cccc"]}
	]}`))
	if err != nil || !slices.Equal(ids, []string{"CVE-2020-26160", "GO-2099-0001"}) {
		t.Errorf("two vulnerabilities: got %v, %v", ids, err)
	}

	ids, err = check(reply(http.StatusOK, `{}`))
	if err != nil || len(ids) != 0 {
		t.Errorf("no vulnerabilities: got %v, %v", ids, err)
	}

	if _, err := check(reply(http.StatusInternalServerError, `{"vulns": []}`)); err == nil {
		t.Error("HTTP 500: want an error")
	}
	if _, err := check(reply(http.StatusOK, `not json`)); err == nil {
		t.Error("unreadable body: want an error")
	}

	unreachable := httptest.NewServer(http.NotFoundHandler())
	unreachable.Close()
	if _, err := checkVulnerability(http.DefaultClient, unreachable.URL, "github.com/dgrijalva/jwt-go", "v3.2.0+incompatible"); err == nil {
		t.Error("unreachable server: want an error")
	}
}
