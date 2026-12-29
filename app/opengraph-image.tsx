import { ImageResponse } from "next/og";

export const alt =
  "Shelby Studio — S3-Compatible AI Object Storage Workspace for Shelby Private Beta";

export const size = {
  width: 1200,
  height: 630,
};

export const contentType = "image/png";

const CAPABILITY_PILLS = [
  "S3 Gateway · region: default",
  "10–64 MiB Multipart",
  "Presigned & Folder Shares",
  "MD5 / ETag Verifier",
  "MCP + DuckDB Ready",
];

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          backgroundColor: "#151112",
          backgroundImage:
            "radial-gradient(circle at 82% 14%, rgba(255, 119, 201, 0.22), transparent 46%), radial-gradient(circle at 18% 92%, rgba(253, 133, 101, 0.14), transparent 45%)",
          color: "#F7F1E9",
          fontFamily: "sans-serif",
          border: "1px solid #30292A",
        }}
      >
        {/* Top brand bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            width: "100%",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "18px",
            }}
          >
            <div
              style={{
                width: "56px",
                height: "56px",
                borderRadius: "14px",
                backgroundColor: "#1D1819",
                border: "1.5px solid #4A3F40",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <svg width="36" height="36" viewBox="0 0 64 64" fill="none">
                <path
                  d="M32 11L49.5 21.1V28.4L42.8 32.2V24.9L32 18.7L21.2 24.9V32.2L14.5 28.4V21.1L32 11Z"
                  fill="#FF77C9"
                />
                <path
                  d="M14.5 35.6L21.2 31.8V39.1L32 45.3L42.8 39.1V31.8L49.5 35.6V42.9L32 53L14.5 42.9V35.6Z"
                  fill="#FF77C9"
                />
                <path
                  d="M32 24.5L38.5 28.25V35.75L32 39.5L25.5 35.75V28.25L32 24.5Z"
                  fill="#FD8565"
                />
              </svg>
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              <span
                style={{
                  fontSize: "28px",
                  fontWeight: 700,
                  letterSpacing: "-0.02em",
                  color: "#F7F1E9",
                }}
              >
                Shelby Studio
              </span>
              <span
                style={{
                  fontSize: "16px",
                  color: "#A8918A",
                }}
              >
                my-shelby-uploader · Open-Source Workspace
              </span>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              padding: "10px 18px",
              borderRadius: "9999px",
              backgroundColor: "#262021",
              border: "1px solid #4A3F40",
              fontSize: "16px",
              fontWeight: 600,
              color: "#FD8565",
            }}
          >
            <div
              style={{
                width: "10px",
                height: "10px",
                borderRadius: "9999px",
                backgroundColor: "#9FE878",
              }}
            />
            <span>Shelby Private Beta</span>
          </div>
        </div>

        {/* Center headline */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "20px",
            maxWidth: "980px",
          }}
        >
          <div
            style={{
              fontSize: "62px",
              fontWeight: 800,
              lineHeight: 1.06,
              letterSpacing: "-0.035em",
              color: "#F7F1E9",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <span>S3-Compatible Object Workspace</span>
            <span style={{ color: "#FF77C9" }}>for AI Datasets &amp; Media.</span>
          </div>
          <div
            style={{
              fontSize: "24px",
              lineHeight: 1.4,
              color: "#BEAB96",
              maxWidth: "880px",
            }}
          >
            Zero-leak server uploads, live prefix explorer, presigned object &amp; folder
            shares, MD5/ETag verification, and ready-to-run DuckDB, boto3 &amp; MCP
            workflows.
          </div>
        </div>

        {/* Bottom capability strip */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "12px",
            alignItems: "center",
          }}
        >
          {CAPABILITY_PILLS.map((pill) => (
            <div
              key={pill}
              style={{
                display: "flex",
                padding: "10px 16px",
                borderRadius: "10px",
                backgroundColor: "#1D1819",
                border: "1px solid #4A3F40",
                fontSize: "16px",
                color: "#F7F1E9",
              }}
            >
              {pill}
            </div>
          ))}
        </div>
      </div>
    ),
    {
      ...size,
    }
  );
}
