import type { LimitTool } from "@fleetfrog/protocol/domain/limits";

const chatgptPlans = new Map([
  ["free", "Free"],
  ["go", "Go"],
  ["plus", "Plus"],
  ["prolite", "Pro 100"],
  ["pro", "Pro 200"],
  ["promax", "Pro 500"],
  ["team", "Business"],
  ["self_serve_business_usage_based", "Business"],
  ["self_serve_business_prolite", "Business Premium"],
  ["business", "Enterprise"],
  ["ent26", "Enterprise"],
  ["enterprise", "Enterprise"],
  ["enterprise_cbp_automation", "Enterprise (Automation)"],
  ["enterprise_cbp_usage_based", "Enterprise"],
  ["hc_consumption", "Enterprise"],
  ["law", "Enterprise"],
  ["finserv", "Enterprise"],
  ["edu", "Edu"],
  ["edu_plus", "Edu Plus"],
  ["edu_pro", "Edu Pro"],
  ["sci", "Academic Researchers"],
  ["sci_plus", "Academic Researchers Plus"],
]);

function readable(plan: string) {
  const words = plan.replaceAll("_", " ");

  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function planName(tool: typeof LimitTool.Type, plan: string | null) {
  if (plan === null) {
    return null;
  }

  if (tool === "grok-build" || tool === "antigravity") {
    return plan;
  }

  if (tool === "claude-code") {
    return readable(plan.replace(/^Claude /, ""));
  }

  return plan === "unknown" ? null : `ChatGPT ${chatgptPlans.get(plan) ?? readable(plan)}`;
}
