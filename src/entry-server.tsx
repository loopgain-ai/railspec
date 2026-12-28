import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { Root } from "./Root";

export { getPrerenderRoutes, SITE_ORIGIN } from "./ssr/routes";

export function renderRoute(urlPath: string): string {
  return renderToString(
    <StrictMode>
      <Root initialPath={urlPath} />
    </StrictMode>
  );
}
