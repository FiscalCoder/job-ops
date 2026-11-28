import {
  type AutomationStatus,
  type AutomationUpdate,
  getAutomationStatus,
  updateAutomation,
} from "@client/api/automation";
import { SettingsSectionFrame } from "@client/pages/settings/components/SettingsSectionFrame";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import {
  dailySearchBlocker,
  describeDailySearch,
  describeGmailSync,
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

  const status = query.data;
  const busy = query.isLoading || mutation.isPending;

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
          <p className="text-xs text-muted-foreground">
            These only stop the scheduled runs. You can still start a search
            or a Gmail sync yourself at any time.
          </p>
        </div>
      )}
    </SettingsSectionFrame>
  );
};
