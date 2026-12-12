# go-flush

A single-file Go CLI (`main.go`) that checks a module's direct dependencies for known vulnerabilities, available updates and licenses.

## Verifying a change

- `go test ./...` is the check. Cover new logic with unit tests in `*_test.go` next to `main.go`.
- `make lint` runs gofmt, go vet, staticcheck and golangci-lint. Don't invoke the linters by hand.
- Don't verify by running the CLI end to end. Every run calls the OSV API and `go list` / `go mod download` once per dependency: it takes 10 s or more, and its output changes as new versions and vulnerabilities are published. Test the logic directly instead, and use `net/http/httptest` for code that talks to OSV.

## Test data

- Keep fixtures in `testdata/` inside this repository. If a test needs a real third-party file, such as a license text, copy it into `testdata/` once and read it from there.
- Work inside the repository. Don't create scratch projects elsewhere or download reference files from the web.
