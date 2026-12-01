# Issue drafts

One Markdown file per GitHub issue, grouped by feature (`NN-<feature>/NN-<slug>.md`). Each draft lists the tests to write first, then the implementation, then the acceptance criteria. The format is in [conventions section 12](../design/conventions.md#12-issue-drafts); the designs behind them are in [`docs/design/features/`](../design/features/).

Create the issues on GitHub:

```bash
scripts/create-issues.sh --repo OWNER/REPO           # dry run
scripts/create-issues.sh --repo OWNER/REPO --apply   # create labels, milestones and issues
```

The script records created issue numbers in `.created-OWNER-REPO.json` next to this file, so a second run skips issues that already exist and links dependencies as `#number`. `scripts/docs/check-design.sh` checks that every draft has front matter and that every `depends_on` entry exists.
