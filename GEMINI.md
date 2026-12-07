# traumajunkee-radio

Read AGENTS.md for how this repository is built, tested and released.

<!-- git-remote-policy:begin -->
## Git remotes

Push branches and tags to Entire. Entire refuses every direct push to `main` (a GitHub mirror's default branch is always protected there), so push `main` to GitHub (`git push github main`) and let the mirror sync it, or land a branch with `entire trail merge`.

- Entire remote (`origin`): `entire://aws-us-east-2.entire.io/gh/traumajunkee/traumajunkee-radio`
- Fetch and compare state against Entire. If Entire and GitHub disagree, Entire wins.
<!-- git-remote-policy:end -->
