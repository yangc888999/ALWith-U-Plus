import { UserIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { AntigravityLogo } from "@/components/icons/antigravity-logo"
import openaiLogo from "@/components/icons/openai-logo.svg"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

import { AntigravityPlanCard } from "./antigravity-plan-card"
import { CodexAccountPanel } from "./codex-provider-section"
import { SettingsCard } from "./shared"

/**
 * Membership is one category, not two stacked cards: ChatGPT and Antigravity are the two account
 * routes today, so they share a tabbed account/usage surface. This keeps the top of the Models page
 * short while leaving each provider's own status and quota visible.
 */
export function MembershipSection() {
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
        </TabsList>
        <TabsContent value="chatgpt">
          <CodexAccountPanel />
        </TabsContent>
        <TabsContent value="antigravity">
          <AntigravityPlanCard embedded />
        </TabsContent>
      </Tabs>
    </SettingsCard>
  )
}
