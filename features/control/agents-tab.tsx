"use client";

/**
 * Field agents, ranked by what actually matters: paid shops, not signups.
 *
 * An agent's worth is the gap between column one and column two — anyone can hand
 * out a free trial; the person who converts it is the one to keep.
 */
import * as React from "react";
import { MapPin, UserRoundCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/shared/bits";
import { Section } from "@/components/shared/section";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import {  } from "@/lib/format";
import { ugxCompact } from "@/lib/format";
import type { ControlData } from "./control-screen";

export function AgentsTab({ data }: { data: ControlData }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const agents = data.agents;
  const selfService = data.tenants.filter((tenant) => !tenant.agent_code).length;
  const top = agents[0];
  const mrrOfAgent = (code: string) =>
    data.tenants
      .filter((tenant) => tenant.agent_code === code && tenant.status === "active")
      .reduce((sum, tenant) => sum + (tenant.billing_cycle === "annual" ? Math.round(tenant.amount_ugx / 12) : tenant.amount_ugx), 0);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label={t("control.agentCount")} value={agents.length} />
        <Stat label={t("control.agentSignups")} value={agents.reduce((sum, row) => sum + row.signups, 0)} />
        <Stat label={t("control.agentPaid")} value={agents.reduce((sum, row) => sum + row.active_paid, 0)} />
        <Stat label={t("control.agentSelf")} value={selfService} />
      </div>

      {agents.length === 0 ? (
        <EmptyState icon={UserRoundCheck} title={t("control.agentsEmpty")} description={t("control.agentsEmptyBody")} />
      ) : (
        <Section title={t("control.agentsTitle")} padded={false}>
          <div className="hidden grid-cols-[1fr_0.6fr_0.6fr_0.6fr_0.8fr_1.4fr_0.8fr] gap-2 border-b bg-muted/40 px-3.5 py-2 text-[9.5px] font-bold uppercase tracking-[0.09em] text-muted-foreground lg:grid">
            <span>{t("control.agent")}</span>
            <span className="text-right">{t("control.agentSignups")}</span>
            <span className="text-right">{t("control.agentPaid")}</span>
            <span className="text-right">{t("control.agentTrials")}</span>
            <span className="text-right">{t("control.agentMrr")}</span>
            <span>{t("control.agentDistricts")}</span>
            <span className="text-right">{t("control.agentSince")}</span>
          </div>
          <ul className="divide-y">
            {agents.map((agent) => {
              const conversion = agent.signups ? Math.round((agent.active_paid / agent.signups) * 100) : 0;
              return (
                <li
                  key={agent.agent_code}
                  className="grid grid-cols-2 items-center gap-1.5 px-3.5 py-2.5 lg:grid-cols-[1fr_0.6fr_0.6fr_0.6fr_0.8fr_1.4fr_0.8fr] lg:gap-2"
                >
                  <div className="col-span-2 flex min-w-0 items-center gap-2 lg:col-span-1">
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px] font-bold">{agent.agent_code}</span>
                    {agent.agent_code === top?.agent_code ? <Badge variant="brand" size="sm">{t("control.agentTop")}</Badge> : null}
                  </div>
                  <Cell label={t("control.agentSignups")} value={String(agent.signups)} />
                  <Cell label={t("control.agentPaid")} value={`${agent.active_paid} · ${conversion}%`} strong />
                  <Cell label={t("control.agentTrials")} value={String(agent.trials)} />
                  <Cell label={t("control.agentMrr")} value={ugxCompact(mrrOfAgent(agent.agent_code))} />
                  <div className="col-span-2 flex flex-wrap items-center gap-1 lg:col-span-1">
                    <MapPin className="size-3 text-muted-foreground" />
                    <span className="text-[10.5px] text-muted-foreground">
                      {agent.districts.slice(0, 3).join(", ")}
                      {agent.districts.length > 3 ? ` +${agent.districts.length - 3}` : ""}
                    </span>
                    {agent.at_risk > 0 ? (
                      <Badge variant="warning" size="sm">
                        {t("control.agentAtRisk", { n: agent.at_risk })}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="col-span-2 text-[10.5px] text-muted-foreground lg:col-span-1 lg:text-right">
                    {fmt.date(agent.first_signup_at)}
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      <p className="text-[10px] leading-snug text-muted-foreground">{t("control.agentsNote")}</p>
    </div>
  );
}

function Cell({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="lg:text-right">
      <span className="text-[9.5px] font-bold uppercase tracking-[0.08em] text-muted-foreground lg:hidden">{label} </span>
      <span className={["text-[11.5px] tabular-nums", strong ? "font-bold" : "text-muted-foreground"].join(" ")}>{value}</span>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="hax-card px-3 py-2">
      <div className="font-display text-[20px] font-bold leading-none tabular-nums">{value}</div>
      <div className="mt-1 text-[9.5px] font-bold uppercase tracking-[0.08em] text-muted-foreground">{label}</div>
    </div>
  );
}
