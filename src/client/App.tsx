import { useEffect, useState } from "react";
import { type LoginState, useLogin } from "./auth/use-login";
import type { AppDeps } from "./deps";
import { AcceptInviteScreen } from "./invites/AcceptInviteScreen";
import { ContactsScreen } from "./invites/ContactsScreen";
import { LoanFormScreen } from "./loans/LoanFormScreen";
import { PrivacyScreen } from "./privacy/PrivacyScreen";
import { href, navigate, useRoute } from "./routes";
import {
  ErrorScreen,
  HomeScreen,
  LoadingScreen,
  LoginRequiredScreen,
  NotFoundScreen,
  WithdrawnScreen,
} from "./screens/screens";
import { SettingsScreen } from "./settings/SettingsScreen";
import { SharedScreen } from "./shared-view/SharedScreen";

type Ready = Extract<LoginState, { status: "ready" }>;

/** The screens for a logged-in user, chosen by the address. */
function LoggedIn({
  deps,
  state,
  onRecheck,
  onWithdrawn,
}: {
  deps: AppDeps;
  state: Ready;
  onRecheck: () => void;
  onWithdrawn: () => void;
}) {
  const route = useRoute();
  const [notice, setNotice] = useState<string | null>(null);

  // A notice belongs to the home screen it was shown on: leaving it clears it.
  useEffect(() => {
    if (route.name !== "home") setNotice(null);
  }, [route.name]);

  const saved = (message: string) => {
    setNotice(message);
    navigate(href.home);
  };

  switch (route.name) {
    case "home":
      return (
        <HomeScreen
          deps={deps}
          displayName={state.displayName}
          isFriend={state.isFriend}
          friendCheck={state.friendCheck}
          addFriendUrl={deps.config.addFriendUrl}
          notice={notice}
          onRecheck={onRecheck}
        />
      );
    case "contacts":
      return <ContactsScreen deps={deps} ownerName={state.displayName} />;
    case "shared":
      return <SharedScreen deps={deps} />;
    case "privacy":
      return <PrivacyScreen deps={deps} />;
    case "settings":
      return (
        <SettingsScreen deps={deps} displayName={state.displayName} onWithdrawn={onWithdrawn} />
      );
    case "invite-accept":
      return (
        <AcceptInviteScreen
          key={route.token}
          deps={deps}
          token={route.token}
          isFriend={state.isFriend}
          friendCheck={state.friendCheck}
          onRecheck={onRecheck}
          onDone={saved}
        />
      );
    case "loan-new":
      return <LoanFormScreen deps={deps} loanId={null} onSaved={saved} />;
    case "loan-edit":
      // `key`: another loan's edit screen starts from scratch, not from the previous one's input.
      return (
        <LoanFormScreen key={route.loanId} deps={deps} loanId={route.loanId} onSaved={saved} />
      );
    case "not-found":
      return <NotFoundScreen />;
  }
}

export function App({ deps }: { deps: AppDeps }) {
  const { state, retry, login, loginAgain, recheckFriend } = useLogin(deps);
  // After 退会 the page must not log in again by itself, so this is checked before anything else.
  const [withdrawn, setWithdrawn] = useState(false);
  // The privacy policy can be read without logging in (an invited person reads it first), so it
  // is shown whatever the login is doing.
  const route = useRoute();
  if (route.name === "privacy") return <PrivacyScreen deps={deps} />;
  if (withdrawn) return <WithdrawnScreen />;

  switch (state.status) {
    case "loading":
      return <LoadingScreen />;
    case "login-required":
      return <LoginRequiredScreen onLogin={login} />;
    case "error":
      return <ErrorScreen kind={state.kind} onRetry={retry} onLoginAgain={loginAgain} />;
    case "ready":
      return (
        <LoggedIn
          deps={deps}
          state={state}
          onRecheck={recheckFriend}
          onWithdrawn={() => setWithdrawn(true)}
        />
      );
  }
}
