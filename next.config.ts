import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@shelby-protocol/sdk", "@shelby-protocol/clay-codes"],
};

export default nextConfig;
