# Storefront infrastructure (AWS CDK)

Deploys `frontend/build` as a public website: a private S3 bucket served only through CloudFront.

## What gets created (us-east-1)

| Resource | Settings |
|----------|----------|
| Site bucket | Block Public Access on, SSE-S3, TLS 1.2+ only, ACLs disabled, server access logs. Readable only by the distribution (Origin Access Control). Emptied and deleted with the stack. |
| CloudFront distribution | HTTPS only (HTTP redirects), HTTP/2 + HTTP/3, IPv6, GET/HEAD only, compression, price class 100. |
| Response headers policy | Content-Security-Policy, HSTS (1 year), X-Content-Type-Options, X-Frame-Options DENY, Referrer-Policy, Permissions-Policy, Cross-Origin-Opener-Policy. |
| CloudFront Function | Rewrites React Router paths (no file extension) to `/index.html`. Missing files still fail. |
| AWS WAF web ACL | AWS IP reputation list, Common Rule Set, Known Bad Inputs, and a limit of 5000 requests per IP per 5 minutes. |
| Log bucket | CloudFront access logs (`AWSLogs/<account>/CloudFront/`, JSON) and S3 access logs (`s3-access/`). Expires objects after 90 days. Kept when the stack is deleted. |

Caching: files under `static/` have hashed names and get `max-age=1 year, immutable`. Everything else gets `no-cache`, so a new deploy shows up on the next page load. Each deploy also invalidates `/*`. Source maps are not uploaded.

`cdk synth` runs [cdk-nag](https://github.com/cdklabs/cdk-nag) (AWS Solutions pack) and fails on any unacknowledged finding. Each acknowledgement in `lib/static-site-stack.ts` states its reason.

## Deploy

```bash
cp .env.example .env   # set ACCOUNT_ID
./deploy.sh            # add -y to skip the confirmations
```

The script gets credentials with ADA when the profile has none, checks the account, builds the frontend, bootstraps CDK if needed, shows `cdk diff`, asks before deploying, then checks the live site: pages return 200, HTTP redirects to HTTPS, security headers are present, and the bucket rejects anonymous requests with 403.

## Remove

```bash
npx cdk destroy ValkeyShopStaticSite
```

The log bucket is retained; delete it by hand if you no longer need the logs.

## Known limits

- No custom domain, so CloudFront uses its default `*.cloudfront.net` certificate, which still accepts TLS 1.0 clients. Add a domain and an ACM certificate to enforce TLS 1.2.
- The CSP allows Google Fonts and `unpkg.com` (Phosphor icon CSS), and `'unsafe-inline'` for styles. Update `lib/static-site-stack.ts` if the frontend adds other origins.
- Cost: AWS WAF is about $9/month (web ACL + 4 rules) plus $0.60 per million requests, on top of CloudFront, S3 and log delivery usage.
