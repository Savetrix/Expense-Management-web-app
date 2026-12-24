import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Nothing frames our own pages (every <iframe> shows S3 files), so no site may frame them (L-34).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
    ];
  },
  // The page was renamed from Expense Claims to Reimbursements; keep old links working.
  async redirects() {
    return [
      { source: "/expense-claims", destination: "/reimbursements", permanent: true },
      { source: "/expense-claims/:path*", destination: "/reimbursements/:path*", permanent: true },
    ];
  },
  // The e-book PDFs live in private/ebooks/ and are read from disk at request
  // time by src/app/ebooks/[slug]/download/route.ts. Next only bundles files it
  // can see being imported, so name the folder here or the deployed function
  // would not contain the PDFs.
  outputFileTracingIncludes: {
    "/ebooks/*/download": ["./private/ebooks/**/*"],
  },
};

export default nextConfig;
