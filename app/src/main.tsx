import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import { clusterApiUrl } from "@solana/web3.js";
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

const endpoint = import.meta.env.VITE_RPC_URL || clusterApiUrl("devnet");

// Phantom и Solflare подключаются автоматически через Wallet Standard — список адаптеров пустой.
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={[]} autoConnect>
        <WalletModalProvider>
          <App />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  </React.StrictMode>,
);
