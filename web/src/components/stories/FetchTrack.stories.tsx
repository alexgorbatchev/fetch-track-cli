import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, within } from "storybook/test";
import { FetchTrack } from "../FetchTrack";

const meta: Meta<typeof FetchTrack> = {
  title: "@alexgorbatchev/fetch-track-web/components/FetchTrack",
  component: FetchTrack,
};

export default meta;

type Story = StoryObj<typeof meta>;

const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const download = canvas.getByRole("button", { name: "Download track" });
    await expect(download).toBeDisabled();
    await userEvent.type(canvas.getByRole("textbox", { name: "Track or URL" }), "Example Artist - Example Track");
    await expect(download).toBeEnabled();
    await userEvent.click(canvas.getByRole("switch", { name: "Verify audio" }));
    await expect(canvas.getByRole("spinbutton", { name: "Minimum bandwidth (kHz)" })).toBeDisabled();
  },
};

export { Default as FetchTrack };
