# ADR 0011: k3s on one EC2 Graviton instance behind CloudFront

- Status: accepted
- Date: 2026-11-30

## Context

The storefront is already on S3 + CloudFront (`infra/lib/static-site-stack.ts`, us-east-1). The backend needs a runtime for Flask, workers, PostgreSQL, two Valkey instances, FalkorDB, OpenSearch and Prometheus. The user prefers portable building blocks over managed AWS services, ARM64 (Graviton), and k3s.

## Decision

- **One EC2 instance**, `m8g.xlarge` (Graviton4, 4 vCPU, 16 GiB) to start, `m8g.2xlarge` when OpenSearch and Grafana run on the same node. Amazon Linux 2023 ARM64. Private subnet, **no public IP**.
- **k3s v1.37.2+k3s1**, single server, `--secrets-encryption`, Traefik (bundled) as ingress on port 80. Local-path volumes on a separate gp3 EBS data volume (`/var/lib/rancher/k3s/storage`), daily snapshots by Amazon Data Lifecycle Manager.
- **CloudFront VPC origin** (`VpcOrigin.withEc2Instance`, supported by `aws-cdk-lib` 2.278.0 in `infra/`) for `/api/*`. The instance security group allows port 80 only from the CloudFront VPC origin. TLS ends at CloudFront; the hop inside AWS is HTTP.
- CloudFront adds an origin custom header `X-Origin-Verify: <secret>`; the API trusts `CloudFront-Viewer-Address` for the client IP (rate limiting) only when that header matches. CloudFront caching is disabled for `/api/*` (if it is ever enabled for catalog GETs, the cache key must include `Accept-Language`, `X-Currency`, `currency` and `locale`); `/api/stream/*` and `/api/delivery/*/track` go to the `realtime` pods; the origin read timeout is 60 s and SSE streams send a comment every 15 s.
- Egress through one NAT gateway (image pulls from GHCR, OS packages, SSM). S3 traffic uses a gateway VPC endpoint. Administration only through SSM Session Manager; no SSH key, no port 22.
- IMDSv2 with hop limit 1, so pods can't use the instance role (which can read every secret under `/valkey-shop/prod/`). Pods that need AWS get their own role through web identity: the k3s service-account issuer is published at `https://<distribution>/oidc` and registered as an IAM OIDC provider ([ci-cd.md](../ci-cd.md) section 3).
- Workloads: PostgreSQL via CloudNativePG 1.30.2 (one instance, Barman Cloud plugin 0.16.0 backups and WAL archive to S3), `valkey-state` and `valkey-cache` StatefulSets, FalkorDB StatefulSet, OpenSearch 3.10.1 single node, Prometheus 3.16.0, Grafana 13.3.2, and the backend Deployments. None has a `NodePort`, `hostPort` or `LoadBalancer`.
- Infrastructure as code: a new CDK stack `ValkeyShopBackend` next to the existing static-site stack.

## Alternatives considered

| Option | Why not |
|--------|---------|
| ECS Fargate / EKS + RDS + ElastiCache | Managed and HA, but AWS-specific and several times the cost for a demo; the user prefers self-run components. |
| Public IP + Let's Encrypt + CloudFront prefix list | Works, but exposes the instance to the internet and adds certificate renewal. VPC origins avoid both. |
| Multi-node k3s | HA needs three nodes and replicated datastores; out of scope for v1 (see Consequences). |

## Consequences

- Single point of failure: an instance or AZ failure takes the API down until the instance is recovered from EBS snapshots (RTO about 30 min, RPO 24 h for volumes; PostgreSQL RPO is minutes thanks to WAL archiving to S3). The storefront and catalog JSON stay up on CloudFront.
- HA path: three k3s servers across AZs, CloudNativePG with 2 replicas, Valkey primary + replicas with Sentinel, an internal NLB as the VPC origin.

```mermaid
flowchart LR
  U[Browser] --> CF[CloudFront + WAF]
  CF -->|/*| S3[(S3 site bucket, OAC)]
  CF -->|/api/* VPC origin, X-Origin-Verify| SG{{SG: CloudFront VPC origin only, port 80}}
  subgraph VPC[VPC us-east-1]
    subgraph PRIV[private subnet]
      SG --> EC2[EC2 m8g.xlarge, k3s]
    end
    NAT[NAT gateway]
  end
  EC2 --> NAT --> GHCR[ghcr.io]
  EC2 --> S3B[(S3 assets + backups)]
  SSM[SSM Session Manager / Run Command] --> EC2
```
