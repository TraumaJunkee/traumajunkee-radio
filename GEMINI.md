# traumajunkee-radio

Read AGENTS.md for how this repository is built, tested and released.

<!-- git-remote-policy:begin -->
## Git remotes

Push to Entire, not GitHub. Entire and GitHub mirror each other, so a push to Entire reaches GitHub as well; never push to GitHub separately.

- Entire remote (`origin`): `entire://aws-us-east-2.entire.io/gh/traumajunkee/traumajunkee-radio`
- Fetch and compare state against Entire. If Entire and GitHub disagree, Entire wins.
<!-- git-remote-policy:end -->
