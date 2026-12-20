import type { MetadataRoute } from "next";

/** Lets a tablet put Eclipse on its home screen and open it without the browser's bars. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Eclipse",
    short_name: "Eclipse",
    description: "논문을 모아두고 AI와 함께 읽는 PDF 리더",
    start_url: "/",
    display: "standalone",
    background_color: "#f7f8fa",
    theme_color: "#ffffff",
    icons: [{ src: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  };
}
