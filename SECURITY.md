# Security

lockdies is local-only: it reads `package.json`, lockfiles, and git index
state from the directory you point it at. It makes no network requests,
runs no install scripts, and never executes code from the audited repo
(the only subprocess is `git` with fixed arguments).

Found a way to make it execute something or leak data? Open a private
security advisory on the GitHub repo instead of a public issue.
