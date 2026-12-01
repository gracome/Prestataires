"use client";

import { useActionState } from "react";
import { PasswordInput } from "@/components/ui/PasswordInput";
import type { GatewayMode } from "@prisma/client";
import {
  adminDisableGatewayAction,
  adminSaveGatewayAction,
  adminTestGatewayAction,
} from "@/app/admin/actions";
import type { ActionState } from "@/lib/validation";

/**
 * FedaPay, set up by the provider herself.
 *
 * The keys are hers and the money lands on her own FedaPay account; the
 * platform only holds the credentials needed to open a payment page in her
 * name. Secrets are never sent back to the browser once saved — the fields
 * stay empty and blank means "keep the one stored".
 */

const EMPTY: ActionState = { status: "idle" };

export function PaymentGatewayForm({
  providerId,
  webhookUrl,
  account,
}: {
  providerId: string;
  webhookUrl: string;
  account: {
    mode: GatewayMode;
    publicKey: string;
    enabled: boolean;
    hasWebhookSecret: boolean;
    lastError: string | null;
  } | null;
}) {
  const [saveState, save, saving] = useActionState(adminSaveGatewayAction, EMPTY);
  const [testState, test, testing] = useActionState(adminTestGatewayAction, EMPTY);

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <p style={muted}>
        Le compte FedaPay est le sien. L’acompte de sa cliente y arrive
        directement : la plateforme ne touche pas à cet argent et ne prélève
        aucune commission. Nous ne faisons que brancher ses clés.
      </p>

      {/* Ouvert tant qu’aucune clé n’est enregistrée, replié ensuite : c’est
          une marche à suivre, pas une notice qu’on relit. */}
      <details open={!account} style={guide}>
        <summary style={guideHead}>Ce qu’il faut obtenir d’elle</summary>

        <ol style={steps}>
          <li>
            Elle crée son compte sur{" "}
            <a href="https://fedapay.com" target="_blank" rel="noopener noreferrer">
              fedapay.com
            </a>
            . Le mode test marche tout de suite, sans aucun document, donc on
            peut tout brancher et vérifier avant que son dossier soit validé.
          </li>
          <li>
            Elle soumet le compte à validation depuis son tableau de bord
            FedaPay. Ce qu’on lui demande de préparer :
            <ul style={inner}>
              <li>
                à son nom : sa pièce d’identité en cours de validité, le numéro
                et une copie scannée ;
              </li>
              <li>au nom d’une entreprise : en plus, son RCCM et son IFU ;</li>
              <li>le contrat de prestation que FedaPay lui fait signer.</li>
            </ul>
            Les copies doivent être des scans nets des originaux.
          </li>
          <li>
            Elle nous transmet ses trois clés, du côté développement de son
            tableau de bord FedaPay. Les clés live ne sortent qu’une fois le
            compte validé.
          </li>
          <li>
            On les enregistre ci-dessous, on déclare l’adresse de webhook dans
            son compte FedaPay, puis on vérifie. Elle n’a rien à faire ici.
          </li>
        </ol>
      </details>

      {account ? (
        <p
          style={{
            ...muted,
            margin: 0,
            fontWeight: 600,
            color: account.enabled ? "inherit" : "var(--admin-muted)",
          }}
        >
          {account.enabled
            ? account.mode === "LIVE"
              ? "Actif : ses clientes règlent leur acompte en ligne."
              : "Actif en mode test : aucun argent réel n'est encaissé."
            : "Inactif : ses acomptes passent par dépôt et envoi de reçu."}
        </p>
      ) : null}

      {account?.lastError ? (
        <p style={{ ...muted, margin: 0, color: "var(--admin-danger, #b42318)" }}>
          Dernière erreur FedaPay : {account.lastError}
        </p>
      ) : null}

      <form action={save} style={{ display: "grid", gap: ".7rem" }}>
        <input type="hidden" name="providerId" value={providerId} />
        <label style={label}>
          Environnement
          <select name="mode" defaultValue={account?.mode ?? "SANDBOX"} className="select">
            <option value="SANDBOX">Test, pour essayer sans argent réel</option>
            <option value="LIVE">Réel, encaisse vraiment</option>
          </select>
        </label>

        <label style={label}>
          Clé publique
          <input
            type="text"
            name="publicKey"
            defaultValue={account?.publicKey ?? ""}
            placeholder="pk_sandbox_…"
            className="input"
            required
          />
        </label>

        <label style={label}>
          Clé secrète
          <PasswordInput
            name="secretKey"
            placeholder={account ? "Inchangée" : "sk_sandbox_…"}
            autoComplete="off"
          />
        </label>

        <label style={label}>
          Clé de signature du webhook
          <PasswordInput
            name="webhookSecret"
            placeholder={account?.hasWebhookSecret ? "Inchangée" : "wh_…"}
            autoComplete="off"
          />
        </label>

        <button type="submit" className="btn btn-secondary" disabled={saving}>
          {saving ? "Enregistrement…" : "Enregistrer les clés"}
        </button>

        <Feedback state={saveState} />
      </form>

      <div>
        <p style={{ ...muted, marginBottom: ".3rem" }}>
          À déclarer comme webhook dans son compte FedaPay. Sans elle, un
          paiement réussi ne confirmerait pas la réservation.
        </p>
        <code style={code}>{webhookUrl}</code>
      </div>

      <form action={test} style={{ display: "grid", gap: ".6rem" }}>
        <input type="hidden" name="providerId" value={providerId} />
        <button type="submit" className="btn btn-primary" disabled={testing || !account}>
          {testing ? "Vérification…" : "Vérifier et activer"}
        </button>
        <Feedback state={testState} />
      </form>

      {account?.enabled ? (
        <form action={adminDisableGatewayAction}>
          <input type="hidden" name="providerId" value={providerId} />
          <button type="submit" className="btn btn-ghost">
            Désactiver le paiement en ligne
          </button>
        </form>
      ) : null}
    </div>
  );
}

function Feedback({ state }: { state: ActionState }) {
  if (state.status === "idle") return null;
  return (
    <p
      role="status"
      style={{
        margin: 0,
        fontSize: ".84rem",
        color: state.status === "error" ? "var(--admin-danger, #b42318)" : "inherit",
      }}
    >
      {state.message}
    </p>
  );
}

const guide = {
  border: "1px solid var(--admin-border, #e6e1dc)",
  borderRadius: 12,
  padding: ".85rem 1rem",
} as const;

const guideHead = {
  fontSize: ".86rem",
  fontWeight: 700,
  cursor: "pointer",
} as const;

const steps = {
  margin: ".7rem 0 0",
  paddingLeft: "1.1rem",
  display: "grid",
  gap: ".5rem",
  fontSize: ".84rem",
  lineHeight: 1.7,
  color: "var(--admin-muted)",
} as const;

const inner = {
  margin: ".35rem 0 .35rem",
  paddingLeft: "1rem",
  display: "grid",
  gap: ".25rem",
} as const;

const muted = {
  margin: 0,
  fontSize: ".85rem",
  lineHeight: 1.65,
  color: "var(--admin-muted)",
} as const;

const label = {
  display: "grid",
  gap: ".3rem",
  fontSize: ".82rem",
  fontWeight: 600,
} as const;

const code = {
  display: "block",
  fontSize: ".78rem",
  wordBreak: "break-all",
  background: "var(--admin-background, rgba(0,0,0,.04))",
  padding: ".5rem .6rem",
  borderRadius: 8,
} as const;
