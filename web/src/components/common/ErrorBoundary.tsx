import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallbackTitle?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : '页面渲染遇到了一点小波动'
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="surface-card flex flex-col items-center justify-center rounded-2xl p-6 text-center space-y-3">
          <AlertTriangle className="h-8 w-8 text-[#C96432]" aria-hidden="true" />
          <div className="text-[15.5px] font-bold text-[#1C2B25]">
            {this.props.fallbackTitle ?? '该区域展示暂时异常'}
          </div>
          <p className="text-[13.5px] text-[#53635C] max-w-md">{this.state.message}</p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#2B6E57] px-4 text-[13.5px] font-semibold text-white hover:bg-[#215744]"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            重新加载这一块
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
