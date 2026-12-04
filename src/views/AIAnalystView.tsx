import { useState } from 'react';
import { BrainCircuit, Send, Sparkles, Trash2 } from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type AccountState,
  type AIChatMessage,
  type Holding,
  type StructuredAIAnalysis,
  type Timeframe,
  type TradeJournalEntry,
  type TradingPair,
} from '../../shared/types.ts';
import { authedFetch } from '../lib/firestoreStore.ts';
import { formatDateTime } from '../utils/format.ts';

const QUICK_PROMPTS = [
  'Should I consider BTC right now?',
  'Analyze ETH.',
  'Which coins have strong momentum?',
  "Explain today's market conditions.",
  'Why did my portfolio lose value?',
  'Compare BTC and SOL.',
  'Analyze my open positions.',
];

interface AIAnalystViewProps {
  selectedSymbol: TradingPair;
  aiMessages: AIChatMessage[];
  account: AccountState;
  holdings: Holding[];
  journal: TradeJournalEntry[];
  onAppendChatPair: (
    userContent: string,
    assistantContent: string,
    symbol: TradingPair
  ) => Promise<void>;
  onClearChat: () => Promise<void>;
}

export function AIAnalystView({
  selectedSymbol,
  aiMessages,
  account,
  holdings,
  journal,
  onAppendChatPair,
  onClearChat,
}: AIAnalystViewProps) {
  const [symbol, setSymbol] = useState<TradingPair>(selectedSymbol);
  const [timeframe, setTimeframe] = useState<Timeframe>('1h');
  const [analysis, setAnalysis] = useState<StructuredAIAnalysis | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const portfolioContext = {
    account,
    holdings,
    recentTrades: journal.slice(0, 10),
  };

  const handleRunStructured = async () => {
    setAnalysisLoading(true);
    setAnalysisError(null);
    try {
      const res = await authedFetch('/api/ai/structured-analysis', {
        method: 'POST',
        body: JSON.stringify({ symbol, timeframe, portfolioContext }),
      });
      const data = (await res.json()) as { analysis?: StructuredAIAnalysis; error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to generate structured analysis.');
      setAnalysis(data.analysis || null);
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : 'AI request failed.');
    } finally {
      setAnalysisLoading(false);
    }
  };

  const handleSendChat = async (messageText?: string) => {
    const text = (messageText ?? chatInput).trim();
    if (!text || chatLoading) return;
    if (!messageText) setChatInput('');
    setChatLoading(true);
    setChatError(null);
    try {
      const res = await authedFetch('/api/ai/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          symbol,
          recentMessages: aiMessages.slice(-8).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          portfolioContext,
        }),
      });
      const data = (await res.json()) as { replyText?: string; error?: string };
      if (!res.ok || !data.replyText) {
        throw new Error(data.error || 'Failed to get AI Analyst reply.');
      }
      await onAppendChatPair(text, data.replyText, symbol);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'AI chat failed.');
    } finally {
      setChatLoading(false);
    }
  };

  const handleClearChat = async () => {
    await onClearChat();
  };

  const structuredFields: Array<{ key: keyof StructuredAIAnalysis; label: string }> = [
    { key: 'marketTrend', label: '01. Market Trend' },
    { key: 'technicalAnalysis', label: '02. Technical Analysis' },
    { key: 'bullishScenario', label: '03. Bullish Scenario' },
    { key: 'bearishScenario', label: '04. Bearish Scenario' },
    { key: 'riskLevel', label: '05. Risk Level' },
    { key: 'potentialEntryZone', label: '06. Potential Entry Zone' },
    { key: 'stopLossConsideration', label: '07. Stop-Loss Consideration' },
    { key: 'takeProfitScenarios', label: '08. Take-Profit Scenarios' },
    { key: 'confidenceEstimate', label: '09. Confidence Estimate' },
    { key: 'reasoningAndLimitations', label: '10. Reasoning & Limitations' },
  ];

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      {/* Left: 10-Section Structured Market Report */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-[#1E2533]">
          <div>
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
              <BrainCircuit className="h-4 w-4 text-blue-500" />
              <span>Structured Market Report (Gemini)</span>
            </h2>
            <p className="text-xs text-slate-500">
              Grounded strictly in real ticker telemetry, EMA/RSI/MACD/BB/VWAP indicators, and portfolio state
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value as TradingPair)}
              className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {SUPPORTED_PAIRS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as Timeframe)}
              className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {TIMEFRAMES.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={analysisLoading}
              onClick={() => void handleRunStructured()}
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{analysisLoading ? 'Analyzing...' : 'Generate Report'}</span>
            </button>
          </div>
        </div>

        {analysisError && (
          <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
            {analysisError}
          </div>
        )}

        {analysis ? (
          <div className="mt-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span>
                {analysis.symbol} · Generated {formatDateTime(analysis.generatedAt)}
              </span>
              <span>
                Source: {analysis.dataSource === 'BINANCE_LIVE' ? 'Binance Live Data' : 'Simulated Fallback'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {structuredFields.map((f) => (
                <div
                  key={f.key}
                  className="rounded border border-slate-200 p-3.5 dark:border-[#1E2533]"
                >
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">
                    {f.label}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {String(analysis[f.key] || '—')}
                  </p>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="py-16 text-center text-xs text-slate-500">
            Select a trading pair and timeframe, then click <strong>Generate Report</strong> for a 10-point institutional analysis. Outputs are probabilistic and never guaranteed.
          </div>
        )}
      </section>

      {/* Right: Conversational AI Analyst */}
      <section className="flex h-[680px] flex-col rounded-md border border-slate-200 bg-white dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-5">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-[#1E2533]">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Analyst Desk Chat
            </h2>
            <p className="text-[11px] text-slate-500">
              Context-aware Q&amp;A across all 9 markets &amp; your portfolio
            </p>
          </div>
          {aiMessages.length > 0 && (
            <button
              type="button"
              onClick={() => void handleClearChat()}
              className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-[11px] text-slate-500 hover:text-red-500 dark:border-[#1E2533]"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear</span>
            </button>
          )}
        </div>

        {/* Quick Action Prompts */}
        <div className="flex flex-wrap gap-1.5 border-b border-slate-200 px-4 py-2.5 dark:border-[#1E2533]">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={chatLoading}
              onClick={() => void handleSendChat(q)}
              className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-300 dark:hover:bg-[#161B26]"
            >
              {q}
            </button>
          ))}
        </div>

        {/* Message Stream */}
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {aiMessages.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              Ask a question above or select one of the institutional prompts to analyze live market setups and open positions.
            </div>
          ) : (
            aiMessages.map((m) => (
              <div
                key={m.id}
                className={`rounded-md p-3 text-xs leading-relaxed ${
                  m.role === 'user'
                    ? 'ml-8 bg-blue-600/12 text-slate-900 dark:text-slate-100'
                    : 'mr-4 border border-slate-200 bg-slate-50 text-slate-700 dark:border-[#1E2533] dark:bg-[#131822] dark:text-slate-200'
                }`}
              >
                <div className="mb-1 flex items-center justify-between text-[10px] text-slate-500">
                  <span className="font-semibold">
                    {m.role === 'user' ? 'Trader' : 'TradeMind AI Analyst'}
                  </span>
                  <span>{formatDateTime(m.createdAt)}</span>
                </div>
                <div className="whitespace-pre-wrap">{m.content}</div>
              </div>
            ))
          )}
          {chatLoading && (
            <div className="mr-8 rounded-md border border-slate-200 p-3 text-xs text-slate-500 dark:border-[#1E2533]">
              Analyzing live telemetry and portfolio metrics...
            </div>
          )}
        </div>

        {chatError && (
          <div className="mx-4 mb-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {chatError}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSendChat();
          }}
          className="flex items-center gap-2 border-t border-slate-200 p-3 dark:border-[#1E2533]"
        >
          <input
            type="text"
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder="Ask about BTC trend, volatility, or portfolio risk..."
            className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:outline-none dark:border-[#1E2533] dark:bg-[#161B26] dark:text-white"
          />
          <button
            type="submit"
            disabled={chatLoading || !chatInput.trim()}
            className="inline-flex h-8 items-center gap-1 rounded bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </form>
      </section>
    </div>
  );
}
