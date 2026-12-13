import { useLogin } from "./auth/use-login";
import type { AppDeps } from "./deps";
import { ErrorScreen, HomeScreen, LoadingScreen, LoginRequiredScreen } from "./screens/screens";

export function App({ deps }: { deps: AppDeps }) {
  const { state, retry, login, loginAgain, recheckFriend } = useLogin(deps);

  switch (state.status) {
    case "loading":
      return <LoadingScreen />;
    case "login-required":
      return <LoginRequiredScreen onLogin={login} />;
    case "error":
      return <ErrorScreen kind={state.kind} onRetry={retry} onLoginAgain={loginAgain} />;
    case "ready":
      return (
        <HomeScreen
          displayName={state.displayName}
          isFriend={state.isFriend}
          friendCheck={state.friendCheck}
          addFriendUrl={deps.config.addFriendUrl}
          onRecheck={recheckFriend}
        />
      );
  }
}
