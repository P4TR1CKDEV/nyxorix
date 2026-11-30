import { useState } from "react";
import { MIT_LICENSE, PRIVACY_POLICY, TERMS_OF_SERVICE } from "../content/legal";
import { useUi, type LegalTab } from "../store/useUi";
import { Modal } from "./common";

const TABS: { id: LegalTab; label: string; text: string }[] = [
  { id: "terms", label: "Terms of Service", text: TERMS_OF_SERVICE },
  { id: "privacy", label: "Privacy Policy", text: PRIVACY_POLICY },
  { id: "license", label: "MIT License", text: MIT_LICENSE },
];

export function LegalModal() {
  const initial = useUi((s) => s.legalTab);
  const close = () => useUi.setState({ legalTab: null });
  const [tab, setTab] = useState<LegalTab>(initial ?? "terms");
  if (!initial) return null;

  const active = TABS.find((t) => t.id === tab) ?? TABS[0];

  return (
    <Modal title="Legal & License" onClose={close} wide>
      <div className="flex gap-1.5 mb-4 bg-white/[0.04] p-1 rounded-full border border-white/[0.08]">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex-1 py-1.5 rounded-full text-xs font-semibold transition ${
              tab === t.id ? "bg-gradient-to-r from-indigo-500 to-fuchsia-500 text-white shadow" : "text-white/55 hover:text-white"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="max-h-[58vh] overflow-y-auto rounded-xl bg-white/[0.03] border border-white/[0.07] p-4 text-xs text-white/75 whitespace-pre-wrap leading-relaxed select-text">
        {active.text}
      </div>
    </Modal>
  );
}
