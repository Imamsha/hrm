import type { AiSettings, AiUsageRow } from '@hrm/shared-types';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  EmptyState,
  ErrorState,
  FormField,
  FormGrid,
  Input,
  Skeleton,
  Table,
} from '@hrm/ui-web';
import { aiSettingsSchema } from '@hrm/validation';
import { RefreshCcw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Page, PageHeader } from '@/app/layout/page';
import { api } from '@/lib/api';
import {
  PROVIDER_LABEL,
  useAiAct,
  useAiSettings,
  useAiStatus,
  useAiUsage,
  useKnowledge,
} from './ai-api';

const SOURCE_LABEL = { LIBRARY_DOCUMENT: 'Company document', KB_ARTICLE: 'Help article' } as const;
const STATUS_VARIANT = { INDEXED: 'success', NO_TEXT: 'warning', FAILED: 'destructive' } as const;

const toInput = (n: number | null) => (n === null ? '' : String(n));
const fromInput = (s: string) => (s.trim() === '' ? null : Number(s));

function SettingsForm({ initial }: { initial: AiSettings }) {
  const [v, setV] = useState({
    enabled: initial.enabled,
    dailyMessageLimit: toInput(initial.dailyMessageLimit),
    monthlyTokenLimit: toInput(initial.monthlyTokenLimit),
    redactPii: initial.redactPii,
  });
  const { error, setError, run } = useAiAct();
  const [saved, setSaved] = useState(false);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        const parsed = aiSettingsSchema.safeParse({
          enabled: v.enabled,
          dailyMessageLimit: fromInput(v.dailyMessageLimit),
          monthlyTokenLimit: fromInput(v.monthlyTokenLimit),
          redactPii: v.redactPii,
        });
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? 'Check the limits');
          return;
        }
        run.mutate(() => api.put('/ai/settings', parsed.data), {
          onSuccess: () => {
            setSaved(true);
          },
        });
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={v.enabled}
          onCheckedChange={(c) => {
            setV({ ...v, enabled: c === true });
          }}
        />{' '}
        Turn on AI for this organization
      </label>
      <FormGrid>
        <FormField
          label="AI requests per person per day"
          description="Assistant messages and AI suggestions in the modules. Leave empty for no daily limit."
        >
          <Input
            inputMode="numeric"
            value={v.dailyMessageLimit}
            onChange={(e) => {
              setV({ ...v, dailyMessageLimit: e.target.value });
            }}
          />
        </FormField>
        <FormField
          label="Tokens per month (organization)"
          description="Includes document indexing. Leave empty for no monthly limit."
        >
          <Input
            inputMode="numeric"
            value={v.monthlyTokenLimit}
            onChange={(e) => {
              setV({ ...v, monthlyTokenLimit: e.target.value });
            }}
          />
        </FormField>
      </FormGrid>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={v.redactPii}
          onCheckedChange={(c) => {
            setV({ ...v, redactPii: c === true });
          }}
        />{' '}
        Mask personal data (e-mails, phone, PAN, ID and account numbers) before it is sent to the AI
        provider
      </label>
      {error ? <Alert tone="destructive">{error}</Alert> : null}
      {saved ? <Alert tone="success">Settings saved.</Alert> : null}
      <div>
        <Button type="submit" disabled={run.isPending}>
          Save settings
        </Button>
      </div>
    </form>
  );
}

function KnowledgeIndex({ enabled }: { enabled: boolean }) {
  const sources = useKnowledge();
  const { error, run } = useAiAct();
  const [queued, setQueued] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Knowledge index</CardTitle>
        <Button
          size="sm"
          variant="outline"
          className="ml-auto"
          disabled={!enabled || run.isPending}
          onClick={() => {
            run.mutate(() => api.post('/ai/knowledge/reindex'), {
              onSuccess: () => {
                setQueued(true);
              },
            });
          }}
        >
          <RefreshCcw /> Re-index now
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Published company documents and help articles are indexed automatically every few minutes.
          The assistant only searches the ones each person is allowed to read.
        </p>
        {error ? <Alert tone="destructive">{error}</Alert> : null}
        {queued ? <Alert tone="info">Re-indexing has been queued.</Alert> : null}
        {sources.isPending ? (
          <Skeleton className="h-24" />
        ) : !sources.data?.length ? (
          <EmptyState
            title="Nothing indexed yet"
            description={
              enabled
                ? 'Publish company documents or help articles; they appear here once indexed.'
                : 'Indexing starts when AI is turned on.'
            }
          />
        ) : (
          <Table className="text-sm" aria-label="Indexed sources">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-2 pr-3 font-normal">Title</th>
                <th className="py-2 pr-3 font-normal">Type</th>
                <th className="py-2 pr-3 font-normal">Passages</th>
                <th className="py-2 pr-3 font-normal">Status</th>
                <th className="py-2 font-normal">Indexed</th>
              </tr>
            </thead>
            <tbody>
              {sources.data.map((s) => (
                <tr key={s.id} className="border-t border-border">
                  <td className="py-2 pr-3">{s.title}</td>
                  <td className="py-2 pr-3">{SOURCE_LABEL[s.sourceType]}</td>
                  <td className="py-2 pr-3">
                    {s.chunks}
                    {s.embedded ? (
                      <span className="ml-1 text-xs text-muted-foreground">(semantic)</span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3">
                    <Badge variant={STATUS_VARIANT[s.status]}>
                      {s.status === 'NO_TEXT' ? 'no text' : s.status.toLowerCase()}
                    </Badge>
                    {s.error ? (
                      <span className="block text-xs text-muted-foreground">{s.error}</span>
                    ) : null}
                  </td>
                  <td className="py-2">{new Date(s.indexedAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

export function AiSettingsPage() {
  const status = useAiStatus();
  const settings = useAiSettings();
  if (status.isPending || settings.isPending) return <Skeleton className="h-64" />;
  if (status.isError || settings.isError) return <ErrorState title="Could not load AI settings" />;
  const s = status.data;
  return (
    <Page>
      <PageHeader
        title="AI settings"
        description="Turn the HR assistant on for your organization and set its limits."
        actions={
          <Button asChild variant="outline">
            <Link to="/admin/ai/usage">Usage &amp; cost</Link>
          </Button>
        }
      />
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Provider</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-1 text-sm">
            <p>
              {PROVIDER_LABEL[s.provider]}
              {s.model ? <span className="text-muted-foreground"> · {s.model}</span> : null}
            </p>
            <p className="text-muted-foreground">
              {s.embeddings
                ? 'Semantic search is on (embeddings endpoint configured).'
                : 'Keyword search only (no embeddings endpoint configured).'}
            </p>
            {s.provider === 'disabled' ? (
              <Alert tone="warning" className="mt-2">
                No AI provider is configured for this deployment, so AI stays unavailable even when
                turned on here. The platform operator sets AI_PROVIDER.
              </Alert>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Organization</CardTitle>
          </CardHeader>
          <CardContent>
            <SettingsForm initial={settings.data} />
          </CardContent>
        </Card>
        <KnowledgeIndex enabled={settings.data.enabled} />
      </div>
    </Page>
  );
}

function Breakdown({
  title,
  rows,
  currency,
}: {
  title: string;
  rows: AiUsageRow[];
  currency: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {!rows.length ? (
          <p className="text-sm text-muted-foreground">No usage.</p>
        ) : (
          <Table className="text-sm" aria-label={title}>
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-2 pr-3 font-normal">Name</th>
                <th className="py-2 pr-3 text-right font-normal">Calls</th>
                <th className="py-2 pr-3 text-right font-normal">Tokens</th>
                <th className="py-2 text-right font-normal">Cost ({currency})</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t border-border">
                  <td className="py-2 pr-3">{r.label}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{r.calls}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{r.tokens.toLocaleString()}</td>
                  <td className="py-2 text-right tabular-nums">{r.cost ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

export function AiUsagePage() {
  const now = new Date();
  const [month, setMonth] = useState(
    `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}`,
  );
  const usage = useAiUsage(month);
  const u = usage.data;
  const tokens = u ? u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens : 0;
  return (
    <Page>
      <PageHeader
        title="AI usage"
        description="Calls, tokens and estimated cost. Estimates use the prices configured for this deployment."
        actions={
          <Input
            type="month"
            aria-label="Month"
            className="w-40"
            value={month}
            onChange={(e) => {
              if (e.target.value) setMonth(e.target.value);
            }}
          />
        }
      />
      {usage.isPending ? (
        <Skeleton className="h-64" />
      ) : usage.isError || !u ? (
        <ErrorState title="Could not load AI usage" />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4" aria-label="Totals">
            {[
              ['Calls', u.calls.toLocaleString()],
              [
                'Tokens',
                u.monthlyTokenLimit
                  ? `${tokens.toLocaleString()} of ${u.monthlyTokenLimit.toLocaleString()}`
                  : tokens.toLocaleString(),
              ],
              [
                'Estimated cost',
                u.cost !== null ? `${u.cost} ${u.currency}` : u.calls ? 'No prices set' : '—',
              ],
              ['Blocked by limits', u.limited.toLocaleString()],
            ].map(([k, val]) => (
              <Card key={k}>
                <CardContent className="flex flex-col gap-1 p-4">
                  <span className="text-xs text-muted-foreground">{k}</span>
                  <span className="text-lg font-semibold tabular-nums">{val}</span>
                </CardContent>
              </Card>
            ))}
          </div>
          {u.refused || u.errors ? (
            <p className="text-sm text-muted-foreground">
              {u.refused} declined by the provider, {u.errors} failed.
            </p>
          ) : null}
          <Breakdown title="By feature" rows={u.byFeature} currency={u.currency} />
          <Breakdown title="By person" rows={u.byUser} currency={u.currency} />
        </div>
      )}
    </Page>
  );
}
