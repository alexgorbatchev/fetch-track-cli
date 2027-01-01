import { DensityProvider, ThemeProvider } from "@alexgorbatchev/shadcn";
import { createRoot } from "react-dom/client";
import { FetchTrack } from "./components/FetchTrack";

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root.");

createRoot(root).render(
  <ThemeProvider defaultTheme="system">
    <DensityProvider density="comfortable" touchOnMobile>
      <FetchTrack />
    </DensityProvider>
  </ThemeProvider>,
);
