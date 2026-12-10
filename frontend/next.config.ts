import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server for the production Docker image (infra/frontend/Dockerfile).
  output: 'standalone',
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  experimental: {
    agentFeedback: true,
  },
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default nextConfig;
