/**
 * The user-facing half of issue tracking: build a redacted report from the
 * log the app already keeps, then let the reader copy it. Nothing is sent.
 */

import { useState } from 'react';
import { ClipboardCopy, FileWarning } from 'lucide-react';
import { useSystem } from '@/store/system';
import { buildIssueReport, getInstallId } from '@/lib/issueReport';

/** Keep in step with package.json; the report is about this build. */
const APP_VERSION = '0.2.0';

export function IssueReportButton() {
  const logs = useSystem((state) => state.logs);
  const [report, setReport] = useState<string | null>(null);
  const [installId, setInstallId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const build = () => {
    const platform =
      typeof navigator === 'undefined' ? 'unknown' : navigator.platform || 'unknown platform';
    const id = getInstallId();
    setInstallId(id);
    setReport(
      buildIssueReport({
        version: APP_VERSION,
        platform,
        installId: id,
        logs,
      }),
    );
    setNotice('Report built on this device. Nothing was sent.');
  };

  const copy = async () => {
    if (report === null) return;
    try {
      await navigator.clipboard.writeText(report);
      setNotice('Copied. Paste it wherever you want to ask for help.');
    } catch {
      setNotice('Copy was blocked. Select the report below and copy it by hand.');
    }
  };

  return (
    <div className="mt-3 space-y-2">
      <button
        type="button"
        onClick={build}
        className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-border px-3 py-2 text-xs text-foreground hover:bg-muted"
      >
        <FileWarning className="h-4 w-4" aria-hidden />
        Build issue report
      </button>
      {report !== null && (
        <>
          <button
            type="button"
            onClick={() => void copy()}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-accent px-3 py-2 text-xs font-medium text-accent-foreground"
          >
            <ClipboardCopy className="h-4 w-4" aria-hidden />
            Copy report
          </button>
          <label className="block text-xs text-muted-foreground" htmlFor="issue-report-text">
            Your report — edit out anything you do not want to share
          </label>
          <textarea
            id="issue-report-text"
            readOnly
            value={report}
            rows={8}
            className="w-full rounded-md border border-border bg-surface p-2 font-mono text-[11px] text-foreground"
          />
        </>
      )}
      {notice !== '' && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
      {installId !== null && (
        <p className="text-[11px] text-muted-foreground">This install: {installId}</p>
      )}
    </div>
  );
}

export default IssueReportButton;
