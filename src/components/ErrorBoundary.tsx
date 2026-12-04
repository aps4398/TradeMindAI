import { Component, type ErrorInfo, type ReactNode } from 'react';
import { signOut } from 'firebase/auth';
import { AlertTriangle, LogOut, RotateCw } from 'lucide-react';
import { auth } from '../lib/firebase.ts';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  isPermissionError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
    isPermissionError: false,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let displayMsg = error.message || 'An unexpected application error occurred.';
    let isPerm = false;
    try {
      const parsed = JSON.parse(error.message) as { error?: string; path?: string; operationType?: string };
      if (parsed && parsed.error) {
        isPerm = parsed.error.toLowerCase().includes('permission');
        displayMsg = `${parsed.error}${parsed.path ? ` (${parsed.operationType || 'op'} on ${parsed.path})` : ''}`;
      }
    } catch {
      // plain error string
    }
    return {
      hasError: true,
      message: displayMsg,
      isPermissionError: isPerm,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[TradeMind ErrorBoundary]', error.message, info.componentStack);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090B0F] p-6 text-slate-100">
        <div className="w-full max-w-md rounded-md border border-red-500/40 bg-[#10141C] p-6 shadow-2xl">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-500" />
            <div className="min-w-0">
              <h1 className="font-display text-base font-bold text-white">
                {this.state.isPermissionError ? 'Account Permission Issue' : 'Application Recovery'}
              </h1>
              <p className="mt-1.5 break-words text-xs leading-relaxed text-slate-400">
                {this.state.message}
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span>Reload Workspace</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  await signOut(auth);
                } finally {
                  window.location.reload();
                }
              }}
              className="inline-flex items-center gap-1.5 rounded border border-[#1E2533] px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-[#161B26]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
