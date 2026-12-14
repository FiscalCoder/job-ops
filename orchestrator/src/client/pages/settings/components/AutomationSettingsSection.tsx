import {
  type AutomationStatus,
  type AutomationUpdate,
  checkGmailAlertsNow,
  getAutomationStatus,
  updateAutomation,
} from "@client/api/automation";
import { SettingsSectionFrame } from "@client/pages/settings/components/SettingsSectionFrame";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  dailySearchBlocker,
  describeAlertRun,
  describeDailySearch,
  describeGmailAlerts,
  describeGmailSync,
  gmailAlertsBlocker,
  gmailSyncBlocker,
} from "./automation-copy";

/**
 * Fork: switches for the signed-in user's own scheduled jobs.
 */

const QUERY_KEY = ["automation"] as const;

interface AutomationRowProps {
  id: string;
  label: string;
  description: string;
  blocker: string | null;
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}

function AutomationRow({
  id,
  label,
  description,
  blocker,
  checked,
  disabled,
  onChange,
}: AutomationRowProps) {
  return (
    <div className="flex items-start gap-3">
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-label={label}
      />
      <div className="space-y-1">
        <label htmlFor={id} className="text-sm font-medium leading-none">
          {label}
        </label>
        <p className="text-xs text-muted-foreground">
          {blocker ?? description}
        </p>
      </div>
    </div>
  );
}

type AutomationSettingsSectionProps = {
  layoutMode?: "accordion" | "panel";
};

export const AutomationSettingsSection: React.FC<
  AutomationSettingsSectionProps
> = ({ layoutMode }) => {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: getAutomationStatus,
  });
  const mutation = useMutation({
    mutationFn: (update: AutomationUpdate) => updateAutomation(update),
    onSuccess: (status: AutomationStatus) => {
      queryClient.setQueryData(QUERY_KEY, status);
    },
    onError: (error: unknown) => {
      toast.error(
        error instanceof Error ? error.message : "Couldn't save that change.",
      );
    },
  });

  const checkNow = useMutation({
    mutationFn: checkGmailAlertsNow,
    onSuccess: (run) => toast.success(describeAlertRun(run)),
    onError: (error: unknown) => {
      toast.error(
        error instanceof Error ? error.message : "Couldn't check Gmail now.",
      );
    },
  });

  const status = query.data;
  const busy = query.isLoading || mutation.isPending;
  const alertsBlocker = status ? gmailAlertsBlocker(status.gmailAlerts) : null;

  return (
    <SettingsSectionFrame
      mode={layoutMode}
      title="Automatic runs"
      value="automation"
    >
      {query.isError ? (
        <p className="text-sm text-destructive">
          Couldn't load your automatic runs. Reload the page to try again.
        </p>
      ) : !status ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <div className="space-y-5">
          <AutomationRow
            id="automation-daily-search"
            label="Daily job search"
            description={describeDailySearch(status.dailySearch)}
            blocker={dailySearchBlocker(status.dailySearch)}
            checked={status.dailySearch.enabled}
            disabled={busy || !status.dailySearch.presetName}
            onChange={(value) => mutation.mutate({ dailySearch: value })}
          />
          <AutomationRow
            id="automation-gmail-sync"
            label="Gmail sync"
            description={describeGmailSync(status.gmailAutoSync)}
            blocker={gmailSyncBlocker(status.gmailAutoSync)}
            checked={status.gmailAutoSync.enabled}
            disabled={busy || status.gmailAutoSync.everyMinutes === null}
            onChange={(value) => mutation.mutate({ gmailAutoSync: value })}
          />
          <AutomationRow
            id="automation-gmail-alerts"
            label="Phone alerts for important emails"
            description={describeGmailAlerts(status.gmailAlerts)}
            blocker={alertsBlocker}
            checked={status.gmailAlerts.enabled}
            disabled={busy || alertsBlocker !== null}
            onChange={(value) => mutation.mutate({ gmailAlerts: value })}
          />
          {status.gmailAlerts.enabled && !alertsBlocker ? (
            <Button
              variant="outline"
              size="sm"
              className="ml-12"
              disabled={checkNow.isPending}
              onClick={() => checkNow.mutate()}
            >
              {checkNow.isPending ? "Checking Gmail…" : "Check now"}
            </Button>
          ) : null}
          {status.autoApply.available ? (
            <AutomationRow
              id="automation-auto-apply"
              label="Apply to jobs by itself"
              description="The server applies to your best jobs, up to 15 a day between 9:00 and 22:00 in India, and submits them without asking you. Off: the application being filled is finished, then no new one starts."
              blocker={null}
              checked={status.autoApply.enabled}
              disabled={busy}
              onChange={(value) => mutation.mutate({ autoApply: value })}
            />
          ) : null}
          <p className="text-xs text-muted-foreground">
            These only stop the scheduled runs. You can still start a search
            or a Gmail sync yourself at any time.
          </p>
        </div>
      )}
    </SettingsSectionFrame>
  );
};
