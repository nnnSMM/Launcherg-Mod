import Toastify from "toastify-js";

type ToastRole = "status" | "alert";

const showToast = (options: {
  text: string;
  duration: number;
  role: ToastRole;
  onClick?: () => void;
  style: Record<string, string>;
}) => {
  const toast = Toastify({
    text: options.text,
    duration: options.duration,
    onClick: options.onClick,
    gravity: "bottom",
    position: "right",
    stopOnFocus: true,
    ariaLive: options.role === "alert" ? "assertive" : "polite",
    style: options.style,
  } as Parameters<typeof Toastify>[0] & { ariaLive: string });
  toast.showToast();
  toast.toastElement?.setAttribute("role", options.role);
  toast.toastElement?.setAttribute("aria-atomic", "true");
};

export const showInfoToast = (
  text: string,
  duration = 3000,
  onClick?: () => void,
) => {
  showToast({
    text,
    duration: duration,
    role: "status",
    onClick,
    style: {
      background: "rgb(var(--color-toast-bg))",
      border: "1px solid rgb(var(--color-editor-border))",
      color: "rgb(var(--color-toast-text))",
      "border-radius": "0.5rem",
      ...(onClick ? { cursor: "pointer" } : {}),
    },
  });
};

export const showErrorToast = (text: string) => {
  showToast({
    text,
    duration: 5000,
    role: "alert",
    style: {
      background: "rgb(var(--color-accent-error))",
      border: "1px solid rgb(var(--color-accent-error))",
      color: "#FFFFFF",
      "border-radius": "0.5rem",
    },
  });
};
