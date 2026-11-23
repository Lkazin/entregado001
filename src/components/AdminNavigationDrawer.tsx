'use client';

import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Pizza, X } from 'lucide-react';

export default function AdminNavigationDrawer({
  open,
  onClose,
  triggerRef,
  storeName,
  children,
}: {
  open: boolean;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  storeName?: string;
  children: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const getFocusable = () =>
      Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), [tabindex="0"]',
        ) || [],
      );
    getFocusable()[0]?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusable();
      const first = focusable[0],
        last = focusable[focusable.length - 1];
      if (!dialogRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        first?.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', keydown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', keydown);
      triggerRef.current?.focus();
    };
  }, [open, triggerRef]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex">
      <div
        className="absolute inset-0 bg-black/75 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-menu-title"
        className="relative flex h-dvh w-[min(90vw,340px)] flex-col overflow-y-auto border-r border-zinc-800/90 bg-[#0b0b0d] px-4 py-5 text-white shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between gap-3 px-1">
          <div className="flex min-w-0 items-center gap-3">
            <Pizza
              className="h-6 w-6 shrink-0 -rotate-12 text-amber-400"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="h-8 w-px shrink-0 bg-zinc-800" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id="admin-menu-title" className="truncate text-base font-bold leading-tight text-white">
                Menu da loja
              </h2>
              <p className="truncate text-xs text-zinc-400">{storeName || 'Bela Pizza'}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar menu"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-zinc-300 transition hover:bg-zinc-900 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
