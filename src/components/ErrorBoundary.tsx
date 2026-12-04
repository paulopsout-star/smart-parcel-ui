import React, { Component, ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { AlertTriangle } from 'lucide-react';
import { toast } from '@/components/ui/use-toast';
import { reportClientError } from '@/lib/client-errors';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error?: Error;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    // Log error and component stack for telemetry
    console.error('ErrorBoundary caught an error:', {
      error: error.message,
      stack: error.stack,
      componentStack: errorInfo.componentStack,
      timestamp: new Date().toISOString()
    });
    reportClientError(error, 'boundary', { componentStack: errorInfo.componentStack ?? undefined });

    // Show user-friendly toast
    toast({
      title: 'Erro na aplicação',
      description: 'Algo deu errado. Tente recarregar a página.',
      variant: 'destructive',
    });
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: undefined });
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="container mx-auto max-w-lg p-6">
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="space-y-3">
              <p>Ops! Algo deu errado ao exibir esta página. Recarregue para continuar; o que você já fez não foi perdido.</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="default" size="sm" onClick={this.handleReload}>
                  Recarregar a página
                </Button>
                <Button variant="outline" size="sm" onClick={this.handleRetry}>
                  Tentar novamente
                </Button>
              </div>
              {this.state.error?.message && (
                <p className="text-xs opacity-80 break-words">Detalhe técnico: {this.state.error.message}</p>
              )}
            </AlertDescription>
          </Alert>
        </div>
      );
    }

    return this.props.children;
  }
}