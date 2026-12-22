import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    root: process.cwd(),
  },
  async redirects() {
    return [
      {
        source: "/article/:id",
        destination: "/news/:id",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
