import type { NextConfig } from 'next';
const config: NextConfig = {
  output: 'standalone',
  turbopack: {root:process.cwd()},
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || '',
  outputFileTracingIncludes: {'/*':['./lib/schema.sql']},
  serverExternalPackages: ['pg', '@electric-sql/pglite', 'dockerode', 'playwright', 'ioredis'],
  poweredByHeader: false,
};
export default config;
