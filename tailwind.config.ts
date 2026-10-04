
import type { Config } from "tailwindcss";
// La configuración de Tailwind DERIVA de los tokens en vez de mantener su
// propia lista de familias. Antes declaraba 'Work Sans', 'Lora' y 'Source
// Code Pro': tres fuentes que no estaban cargadas en ninguna parte del
// proyecto, así que las utilidades `font-heading` / `font-sans` / `font-mono`
// caían siempre a la fuente de sistema mientras el canvas sí usaba las suyas.
// Dos sistemas de tipografía que no se parecían. Ahora hay uno.
import { FONT } from "./src/design/tokens";

export default {
  darkMode: ["class"],
  content: [
    "./pages/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./app/**/*.{ts,tsx}",
    "./src/**/*.{ts,tsx}",
  ],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: { "2xl": "1400px" },
    },
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
      },
      keyframes: {
        // `value-glow` se eliminó: estaba declarado aquí pero ninguna clase de
        // `src/` lo usaba (verificado con grep). Un keyframe sin uso en la
        // configuración de Tailwind es ruido que esconde los que sí importan.
        "fade-in": {
          "0%": { opacity: "0", transform: "translateY(4px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
      },
      animation: {
        "fade-in": "fade-in 200ms ease-out",
      },
      fontFamily: {
        // Stacks completos desde tokens, con su fallback de sistema. Un solo
        // lugar donde cambiar una familia tipográfica.
        sans: [FONT.sans],
        heading: [FONT.display],
        mono: [FONT.mono],
      },
    },
  },
  plugins: [
    require("tailwindcss-animate"),
    function ({ addUtilities }) {
      const newUtilities = {
        ".text-gradient-soft": {
          background: "linear-gradient(to bottom, #FFFFFF, #F2FCE2)",
          "-webkit-background-clip": "text",
          "background-clip": "text",
          color: "transparent",
          "text-shadow": "0 0 5px rgba(255,255,255,0.3)",
        },
      };
      addUtilities(newUtilities);
    },
  ],
} satisfies Config;
