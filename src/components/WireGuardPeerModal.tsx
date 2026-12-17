import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, QrCode, X } from 'lucide-react';
import type { WireGuardPeerClientBundle } from '../../shared/networkTypes';
import { KineticSlashes } from './LlameroMark';

interface WireGuardPeerModalProps {
  bundle: WireGuardPeerClientBundle;
  onClose: () => void;
}

export function WireGuardPeerModal({ bundle, onClose }: WireGuardPeerModalProps) {
  const [copiedConf, setCopiedConf] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [qrBlobUrl, setQrBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    const blob = new Blob([bundle.qrSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    setQrBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [bundle.qrSvg]);

  const handleCopyConf = async () => {
    try {
      await navigator.clipboard.writeText(bundle.configText);
      setCopiedConf(true);
      setTimeout(() => setCopiedConf(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(bundle.tunnelUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleDownloadConf = () => {
    const blob = new Blob([bundle.configText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = bundle.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`WireGuard configuration for ${bundle.peerName}`}
    >
      <div className="w-full max-w-2xl rounded-sm border border-border-strong bg-surface shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border-subtle flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <QrCode className="h-4 w-4 text-accent shrink-0" />
            <h2 className="kinetic-heading text-sm text-ink truncate">
              {bundle.peerName} — WireGuard Client Config
            </h2>
            <KineticSlashes size="xs" />
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-sm text-ink-muted hover:text-ink hover:bg-elevated transition-colors cursor-pointer"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
          {/* Mobile QR Code */}
          <div className="md:col-span-5 flex flex-col items-center gap-3">
            <div className="w-full aspect-square max-w-[220px] rounded-sm border border-border-strong bg-white p-3 flex items-center justify-center">
              {qrBlobUrl ? (
                <img
                  src={qrBlobUrl}
                  alt={`WireGuard QR code for ${bundle.peerName}`}
                  className="w-full h-full object-contain"
                />
              ) : (
                <span className="text-xs text-ink-muted">Generating QR...</span>
              )}
            </div>
            <p className="text-[11px] text-ink-muted text-center leading-relaxed">
              Scan with the official WireGuard app on iOS or Android to import this tunnel instantly.
            </p>
          </div>

          {/* Client .conf & Remote URL */}
          <div className="md:col-span-7 space-y-3.5 min-w-0">
            <div className="space-y-1">
              <div className="text-[11px] text-ink-muted">Remote Llamero URL once connected</div>
              <div className="flex items-center justify-between gap-2 rounded-sm border border-border-subtle bg-canvas px-3 py-2">
                <code className="font-mono text-xs text-status-ok truncate">
                  {bundle.tunnelUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="inline-flex items-center gap-1 text-[11px] text-ink-secondary hover:text-ink whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-status-ok" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy URL</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-ink-muted">
                <span className="font-mono">{bundle.filename}</span>
                <span>Contains client private key</span>
              </div>
              <pre className="rounded-sm border border-border-subtle bg-code-bg p-3 font-mono text-[11px] text-ink-secondary overflow-x-auto max-h-56 leading-relaxed">
                {bundle.configText}
              </pre>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleCopyConf()}
                className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink hover:border-accent transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedConf ? <Check className="h-3.5 w-3.5 text-status-ok" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedConf ? 'Copied Config' : 'Copy Config'}
              </button>
              <button
                type="button"
                onClick={handleDownloadConf}
                className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                Download .conf
              </button>
            </div>
          </div>
        </div>

        <div className="px-5 py-2.5 border-t border-border-subtle bg-canvas/60 text-[11px] text-ink-muted flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5">
            <ExternalLink className="h-3 w-3 text-accent shrink-0" />
            Forward UDP port on your router if connecting from outside your LAN.
          </span>
          <span className="font-mono">X25519 + ChaCha20-Poly1305</span>
        </div>
      </div>
    </div>
  );
}
