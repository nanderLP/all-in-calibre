import { createRoot } from "react-dom/client";
import "@fontsource-variable/schibsted-grotesk";
import "@fontsource/jetbrains-mono/400.css";
import "./styles.css";
import { Root } from "./Root.tsx";

// Only there over HTTPS and on localhost.
if (import.meta.env.PROD && "serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(console.error);

createRoot(document.getElementById("root")!).render(<Root />);
