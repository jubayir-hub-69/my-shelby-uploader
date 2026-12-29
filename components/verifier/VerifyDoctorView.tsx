"use client";

import { Activity, ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "@/lib/shelby/cn";
import type { DoctorReport, RuntimeCapabilities } from "@/lib/shelby/types";

import { DoctorPanel } from "./DoctorPanel";
import { IntegrityVerifierPanel } from "./IntegrityVerifierPanel";

export interface VerifyDoctorViewProps {
  bucket: string;
  endpoint: string;
  initialKey?: string;
  initialSection?: "doctor" | "verifier";
  capabilities: RuntimeCapabilities;
  readOnly: boolean;
  doctorReport: DoctorReport | null;
  onDoctorUpdated: (report: DoctorReport) => void;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
}

const SECTIONS = [
  {
    id: "doctor" as const,
    label: "Connection Doctor & Live Probe",
    icon: Activity,
  },
  {
    id: "verifier" as const,
    label: "Cryptographic MD5 / ETag Verifier",
    icon: ShieldCheck,
  },
];

export function VerifyDoctorView({
  bucket,
  endpoint,
  initialKey,
  initialSection,
  capabilities,
  readOnly,
  doctorReport,
  onDoctorUpdated,
  onNotify,
}: VerifyDoctorViewProps): React.JSX.Element {
  const defaultSection: "doctor" | "verifier" =
    initialSection ?? (initialKey ? "verifier" : "doctor");

  const [sectionOverride, setSectionOverride] = useState<{
    forInitial: "doctor" | "verifier" | undefined;
    forKey: string | undefined;
    value: "doctor" | "verifier";
  } | null>(null);

  const activeSection: "doctor" | "verifier" =
    sectionOverride &&
    sectionOverride.forInitial === initialSection &&
    sectionOverride.forKey === initialKey
      ? sectionOverride.value
      : defaultSection;

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function selectSection(next: "doctor" | "verifier") {
    setSectionOverride({
      forInitial: initialSection,
      forKey: initialKey,
      value: next,
    });
  }

  function handleTabKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (e.key === "ArrowRight") {
      nextIndex = (index + 1) % SECTIONS.length;
    } else if (e.key === "ArrowLeft") {
      nextIndex = (index - 1 + SECTIONS.length) % SECTIONS.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = SECTIONS.length - 1;
    }
    if (nextIndex !== null) {
      e.preventDefault();
      const target = SECTIONS[nextIndex];
      selectSection(target.id);
      tabRefs.current[nextIndex]?.focus();
    }
  }

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-primary">
          Verify &amp; Doctor
        </h1>
        <p className="max-w-3xl text-sm text-secondary">
          Run read-only Shelby S3 Gateway diagnostics, execute an explicit opt-in 4 KiB round-trip
          probe with verified cleanup, or locally verify MD5 and multipart ETags via streaming
          WebAssembly hashing.
        </p>
      </header>

      {/* Semantic Sub-Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Verify and Doctor tools"
        className="flex flex-wrap gap-1 border-b border-border-subtle"
      >
        {SECTIONS.map((section, idx) => {
          const Icon = section.icon;
          const isSelected = activeSection === section.id;
          return (
            <button
              key={section.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`verify-doctor-tab-${section.id}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`verify-doctor-panel-${section.id}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => selectSection(section.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className={cn(
                "shelby-tab shelby-touch-target inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium transition-colors",
                isSelected
                  ? "text-primary"
                  : "text-muted hover:text-primary",
              )}
            >
              <Icon
                className={cn(
                  "h-4 w-4",
                  isSelected ? "text-accent-pink" : "text-muted",
                )}
                aria-hidden="true"
              />
              {section.label}
              {section.id === "doctor" && doctorReport && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-2 w-2 rounded-full",
                    doctorReport.ok ? "bg-status-success" : "bg-status-danger",
                  )}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Panels */}
      <div
        id="verify-doctor-panel-doctor"
        role="tabpanel"
        aria-labelledby="verify-doctor-tab-doctor"
        hidden={activeSection !== "doctor"}
      >
        {activeSection === "doctor" && (
          <DoctorPanel
            bucket={bucket}
            endpoint={endpoint}
            capabilities={capabilities}
            readOnly={readOnly}
            doctorReport={doctorReport}
            onDoctorUpdated={onDoctorUpdated}
            onNotify={onNotify}
          />
        )}
      </div>

      <div
        id="verify-doctor-panel-verifier"
        role="tabpanel"
        aria-labelledby="verify-doctor-tab-verifier"
        hidden={activeSection !== "verifier"}
      >
        {activeSection === "verifier" && (
          <IntegrityVerifierPanel
            bucket={bucket}
            endpoint={endpoint}
            initialKey={initialKey}
            onNotify={onNotify}
          />
        )}
      </div>
    </div>
  );
}
