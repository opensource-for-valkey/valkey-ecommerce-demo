#!/usr/bin/env node
import * as path from 'node:path';
import { App, Tags, Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { StaticSiteStack } from '../lib/static-site-stack';

// CloudFront-scoped WAF web ACLs and CloudFront log delivery only exist in us-east-1.
const REGION = 'us-east-1';

// Only ACCOUNT_ID from infra/.env counts: never fall back to whatever account the
// current credentials point at.
const account = process.env.ACCOUNT_ID;
if (!account || !/^\d{12}$/.test(account)) {
  throw new Error('Set ACCOUNT_ID (12 digits) in infra/.env and run ./deploy.sh.');
}

const app = new App();

new StaticSiteStack(app, 'ValkeyShopStaticSite', {
  env: { account, region: REGION },
  description: 'Valkey e-commerce demo: private S3 bucket behind CloudFront (OAC) with AWS WAF',
  siteBuildDir: path.join(__dirname, '..', '..', 'frontend', 'build'),
});

Tags.of(app).add('project', 'valkey-ecommerce-demo');
Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));
