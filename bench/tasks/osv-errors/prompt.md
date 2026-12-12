When the OSV request fails (network error, timeout, non-200 response or unreadable body), `checkVulnerability` returns "" and the dependency is reported as safe. For a security tool that is a false negative. It also reports only the first vulnerability it finds.

Change it to `checkVulnerability(client *http.Client, url, pkg, version string) ([]string, error)`:
- return the ID of every vulnerability, using the first `CVE-` alias when there is one and the OSV ID otherwise
- return an error for any failure instead of an empty result
- callers pass the shared HTTP client and `osvAPIURL`

A dependency whose check failed must not count as safe: report it separately in both the text and the JSON output.
