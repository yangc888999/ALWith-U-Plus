import { UserIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { AntigravityLogo } from "@/components/icons/antigravity-logo"
import { ClaudeLogo } from "@/components/icons/claude-logo"
import openaiLogo from "@/components/icons/openai-logo.svg"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

import { AntigravityPlanCard } from "./antigravity-plan-card"
import { ClaudeProviderCard } from "./claude-provider-card"
import { CodexAccountPanel } from "./codex-provider-section"
import { SettingsCard } from "./shared"

/**
 * Membership is one category, not stacked cards. ChatGPT, Antigravity and Claude each keep an
 * independent account route, while sharing one tabbed account/usage surface. Google membership is
 * served by Antigravity; the retired standalone Gemini route stays out of this surface.
 */
export function MembershipSection({
  providerRevision = 0,
  providerBusy = false,
  onProviderApplied
}: {
  providerRevision?: number
  providerBusy?: boolean
  onProviderApplied?: () => void
} = {}) {
  const { t } = useTranslation()
  return (
    <SettingsCard
      title={t("provider.membershipTitle")}
      desc={t("provider.membershipDesc")}
      icon={<UserIcon className="size-4 shrink-0" />}
    >
      <Tabs defaultValue="chatgpt" className="gap-4" data-testid="membership-tabs">
        <TabsList className="w-full @min-[28rem]/settings-card:w-fit">
          <TabsTrigger value="chatgpt">
            <img src={openaiLogo} alt="" className="size-4 dark:invert" />
            ChatGPT
          </TabsTrigger>
          <TabsTrigger value="antigravity">
            <AntigravityLogo className="size-4" />
            Antigravity
          </TabsTrigger>
          <TabsTrigger value="claude">
            <ClaudeLogo className="size-4" />
            Claude
          </TabsTrigger>
        </TabsList>
        <TabsContent value="chatgpt">
          <CodexAccountPanel />
        </TabsContent>
        <TabsContent value="antigravity">
          <AntigravityPlanCard embedded />
        </TabsContent>
        <TabsContent value="claude">
          <ClaudeProviderCard revision={providerRevision} busy={providerBusy} onApplied={onProviderApplied} />
        </TabsContent>
      </Tabs>
    </SettingsCard>
  )
}
