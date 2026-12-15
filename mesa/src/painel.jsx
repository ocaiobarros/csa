import React from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "framer-motion";
import Painel from "./Painel.jsx";
import "./estilo.css";
import "./painel.css";

createRoot(document.getElementById("raiz")).render(
  <MotionConfig reducedMotion="user">
    <Painel />
  </MotionConfig>,
);
