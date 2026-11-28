import * as fs from 'node:fs';
import * as path from 'node:path';
import { Aws, CfnOutput, Duration, RemovalPolicy, Stack, Validations, type StackProps } from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import type { Construct } from 'constructs';

export interface StaticSiteStackProps extends StackProps {
  /** Directory holding the production build of the React app (frontend/build). */
  readonly siteBuildDir: string;
  /**
   * Requests allowed per client IP in any 5-minute window before AWS WAF blocks it.
   * Kept high because hackathon attendees often share one venue IP.
   * @default 5000
   */
  readonly rateLimitPer5Min?: number;
}

/**
 * Public storefront for anonymous shoppers.
 *
 * - The S3 bucket is private (Block Public Access, TLS only, no ACLs). Only this
 *   CloudFront distribution can read it, through Origin Access Control.
 * - CloudFront serves HTTPS only, with security headers and a Content Security Policy.
 * - AWS WAF applies AWS managed rules and a per-IP rate limit.
 * - CloudFront access logs (standard logging v2) and S3 server access logs go to a
 *   separate private log bucket that expires objects after 90 days.
 *
 * The site is public content, so the distribution has no authentication.
 * Must be deployed in us-east-1: CloudFront-scoped WAF web ACLs and CloudFront
 * log delivery sources only exist there.
 */
export class StaticSiteStack extends Stack {
  public readonly distribution: cloudfront.Distribution;

  constructor(scope: Construct, id: string, props: StaticSiteStackProps) {
    super(scope, id, props);

    const buildDir = path.resolve(props.siteBuildDir);
    for (const required of ['index.html', 'static']) {
      if (!fs.existsSync(path.join(buildDir, required))) {
        throw new Error(
          `Missing ${required} in ${buildDir}. Run "npm ci && npm run build" in frontend/ first.`,
        );
      }
    }

    // ---------- Log bucket ----------
    const logBucket = new s3.Bucket(this, 'LogBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: false,
      lifecycleRules: [
        { expiration: Duration.days(90), abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
      // Logs are audit records: keep them if the stack is deleted.
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // ---------- Site bucket ----------
    const siteBucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      serverAccessLogsBucket: logBucket,
      serverAccessLogsPrefix: 's3-access/site/',
      // Contents are rebuilt from source on every deploy, so the bucket is disposable.
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // ---------- AWS WAF ----------
    const managedRule = (name: string, priority: number): wafv2.CfnWebACL.RuleProperty => ({
      name,
      priority,
      overrideAction: { none: {} },
      statement: { managedRuleGroupStatement: { vendorName: 'AWS', name } },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: name,
        sampledRequestsEnabled: true,
      },
    });

    const webAcl = new wafv2.CfnWebACL(this, 'WebAcl', {
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: 'ValkeyShopWebAcl',
        sampledRequestsEnabled: true,
      },
      rules: [
        managedRule('AWSManagedRulesAmazonIpReputationList', 0),
        {
          name: 'RateLimitPerIp',
          priority: 1,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              aggregateKeyType: 'IP',
              limit: props.rateLimitPer5Min ?? 5000,
              evaluationWindowSec: 300,
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'RateLimitPerIp',
            sampledRequestsEnabled: true,
          },
        },
        managedRule('AWSManagedRulesCommonRuleSet', 2),
        managedRule('AWSManagedRulesKnownBadInputsRuleSet', 3),
      ],
    });

    // ---------- Response headers ----------
    // Third-party origins the app loads today: Google Fonts (main.css @import) and
    // Phosphor icon CSS + fonts from unpkg.com (src/helper/PhosphorIconInit.js).
    // 'unsafe-inline' for styles only: React components use inline style attributes.
    const csp = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
      "font-src 'self' data: https://fonts.gstatic.com https://unpkg.com",
      "img-src 'self' data: blob:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      'upgrade-insecure-requests',
    ].join('; ');

    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      comment: 'Security headers for the Valkey shop storefront',
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: csp, override: true },
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(365),
          includeSubdomains: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
      },
      customHeadersBehavior: {
        customHeaders: [
          {
            header: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
            override: true,
          },
          { header: 'Cross-Origin-Opener-Policy', value: 'same-origin', override: true },
        ],
      },
    });

    // ---------- SPA routing ----------
    // Rewrite client-side routes (paths whose last segment has no file extension)
    // to /index.html. Requests for real files pass through, so a missing asset
    // still fails instead of returning the HTML shell.
    const spaRewrite = new cloudfront.Function(this, 'SpaRewrite', {
      comment: 'Serve index.html for React Router paths',
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var lastSegment = uri.substring(uri.lastIndexOf('/') + 1);
  if (lastSegment.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}`),
    });

    // ---------- CloudFront ----------
    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: 'Valkey e-commerce demo storefront',
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      enableIpv6: true,
      webAclId: webAcl.attrArn,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket, {
          originAccessLevels: [cloudfront.AccessLevel.READ],
        }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        cachedMethods: cloudfront.CachedMethods.CACHE_GET_HEAD,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: securityHeaders,
        compress: true,
        functionAssociations: [
          { function: spaRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
        ],
      },
    });

    // ---------- CloudFront access logs (standard logging v2) ----------
    // With no prefix on the destination, CloudFront writes to AWSLogs/<account>/CloudFront/.
    logBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AWSLogDeliveryWrite',
        principals: [new iam.ServicePrincipal('delivery.logs.amazonaws.com')],
        actions: ['s3:PutObject'],
        resources: [logBucket.arnForObjects(`AWSLogs/${Aws.ACCOUNT_ID}/*`)],
        conditions: {
          StringEquals: {
            's3:x-amz-acl': 'bucket-owner-full-control',
            'aws:SourceAccount': Aws.ACCOUNT_ID,
          },
          ArnLike: {
            'aws:SourceArn': `arn:${Aws.PARTITION}:logs:${Aws.REGION}:${Aws.ACCOUNT_ID}:delivery-source:*`,
          },
        },
      }),
    );

    const logSource = new logs.CfnDeliverySource(this, 'CloudFrontLogSource', {
      name: `${this.stackName}-cf-access`,
      logType: 'ACCESS_LOGS',
      resourceArn: this.distribution.distributionArn,
    });
    const logDestination = new logs.CfnDeliveryDestination(this, 'CloudFrontLogDestination', {
      name: `${this.stackName}-cf-access-s3`,
      destinationResourceArn: logBucket.bucketArn,
      outputFormat: 'json',
    });
    logDestination.node.addDependency(logBucket.policy!);
    const logDelivery = new logs.CfnDelivery(this, 'CloudFrontLogDelivery', {
      deliverySourceName: logSource.name,
      deliveryDestinationArn: logDestination.attrArn,
    });
    logDelivery.addResourceDependency(logSource);

    // ---------- Site content ----------
    // Hashed bundles under static/ never change for a given name: cache for a year.
    // Old bundles are kept (prune: false) so open tabs on the previous release can
    // still lazy-load their chunks after a deploy.
    const staticDeployment = new s3deploy.BucketDeployment(this, 'DeployStaticAssets', {
      sources: [s3deploy.Source.asset(path.join(buildDir, 'static'), { exclude: ['**/*.map'] })],
      destinationBucket: siteBucket,
      destinationKeyPrefix: 'static/',
      prune: false,
      cacheControl: [
        s3deploy.CacheControl.setPublic(),
        s3deploy.CacheControl.maxAge(Duration.days(365)),
        s3deploy.CacheControl.immutable(),
      ],
      memoryLimit: 1024,
    });

    // Everything else (index.html, images, fonts, CSS under assets/) keeps its
    // name across releases, so browsers revalidate it on every load.
    const shellDeployment = new s3deploy.BucketDeployment(this, 'DeploySiteShell', {
      sources: [s3deploy.Source.asset(buildDir, { exclude: ['static/**', '**/*.map', '.htaccess', '_redirects'] })],
      destinationBucket: siteBucket,
      // Keep prune from deleting the bundles uploaded by DeployStaticAssets.
      exclude: ['static/*'],
      prune: true,
      cacheControl: [s3deploy.CacheControl.noCache()],
      distribution: this.distribution,
      distributionPaths: ['/*'],
      memoryLimit: 1024,
    });
    // Upload the new bundles before the index.html that references them.
    shellDeployment.node.addDependency(staticDeployment);

    new CfnOutput(this, 'SiteUrl', { value: `https://${this.distribution.distributionDomainName}` });
    new CfnOutput(this, 'DistributionId', { value: this.distribution.distributionId });
    new CfnOutput(this, 'BucketName', { value: siteBucket.bucketName });
    new CfnOutput(this, 'BucketRegionalDomainName', { value: siteBucket.bucketRegionalDomainName });
    new CfnOutput(this, 'LogBucketName', { value: logBucket.bucketName });

    this.addNagSuppressions(logBucket);
  }

  private addNagSuppressions(logBucket: s3.Bucket): void {
    Validations.of(logBucket).acknowledge({
      id: 'AwsSolutions-S1',
      reason: 'This is the access log bucket; logging it to itself would loop.',
    });
    const distributionAcks = [
      {
        id: 'AwsSolutions-CFR1',
        reason: 'Public storefront for a global audience; no geo restriction wanted.',
      },
      {
        id: 'AwsSolutions-CFR3',
        reason: 'Access logging uses CloudFront standard logging v2 (AWS::Logs::Delivery), which cdk-nag does not detect.',
      },
      {
        id: 'AwsSolutions-CFR4',
        reason:
          'No custom domain: the default *.cloudfront.net certificate does not allow setting a minimum TLS version. Add a domain + ACM certificate to enforce TLSv1.2_2021.',
      },
    ];
    for (const ack of distributionAcks) Validations.of(this.distribution).acknowledge(ack);

    // The singleton Lambda that CDK creates for BucketDeployment. Its role and
    // runtime are owned by aws-cdk-lib, which scopes S3 access to the CDK assets
    // bucket and the site bucket; the Resource::* grant is cloudfront:CreateInvalidation.
    const deploymentHandlers = this.node.children.filter((c) =>
      c.node.id.startsWith('Custom::CDKBucketDeployment'),
    );
    if (deploymentHandlers.length === 0) {
      throw new Error('BucketDeployment handler not found; update the cdk-nag acknowledgements.');
    }
    for (const handler of deploymentHandlers) {
      for (const id of ['AwsSolutions-IAM4', 'AwsSolutions-IAM5', 'AwsSolutions-L1']) {
        Validations.of(handler).acknowledge({
          id,
          reason: 'CDK-managed BucketDeployment handler: role, policy and runtime come from aws-cdk-lib.',
        });
      }
    }
  }
}
