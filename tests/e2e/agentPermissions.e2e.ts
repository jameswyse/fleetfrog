import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";

test("[deterministic] agent permissions keep the focused cell and confirmation beside the machine", async ({
  browser,
  screen,
}) => {
  const demo = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.setViewport({ width: 820, height: 1000 });
    await browser.goto(demo.url + "/settings/agents");
    await expect(screen.getByRole("link", { name: /homelab/ }).first()).toBeVisible();
    await expect(screen.getByRole("button", { name: /on homelab ·/ })).toHaveCount(0);
    const receive = screen.getByRole("button", { name: "Receive files on MacBook Pro · On" });
    await receive.press("Enter");
    await expect(screen.getByRole("button", { name: "Turn off", exact: true })).toBeVisible();

    const fits = () =>
      browser.evaluate<boolean>(`(()=>{
      const grid=document.querySelector('main [role="region"][aria-label="Agent permissions"]');
      const row=grid.querySelector("tbody th").getBoundingClientRect();
      const panel=grid.querySelector("td[colspan] div").getBoundingClientRect();
      const bounds=grid.getBoundingClientRect();
      return grid.scrollLeft>0 && row.left===bounds.left && panel.left>=bounds.left && panel.right<=bounds.right+1 && document.documentElement.scrollWidth===innerWidth;
    })()`);

    await expect.poll(fits).toBe(true);

    await expect(screen.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    const send = screen.getByRole("button", { name: "Send files on MacBook Pro · On" });
    await send.press("Enter");
    await expect(screen.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await browser.keyboard.press("Escape");
    await expect(send).toBeFocused();
    await receive.press("Enter");
    await expect(screen.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await browser.keyboard.press("Escape");
    await expect(receive).toBeFocused();

    for (let index = 0; index < 4; index++) {
      await browser.keyboard.press("Shift+Tab");
      await expect
        .poll(() =>
          browser.evaluate<boolean>(
            'document.activeElement.getBoundingClientRect().left >= document.querySelector("tbody th").getBoundingClientRect().right',
          ),
        )
        .toBe(true);
    }

    await browser.setViewport({ width: 390, height: 844 });
    await screen.getByRole("button", { name: "Change permission" }).click();
    await screen.getByRole("button", { name: /^Let the hub update FleetFrog/ }).click();
    await screen.getByRole("checkbox", { name: "MacBook Pro" }).click();
    await screen.getByRole("checkbox", { name: "Mac Studio" }).click();
    await screen.getByRole("button", { name: "Turn on for 2 machines" }).click();
    await expect(screen.getByText("Updated 2 machines.")).toBeVisible();
    await expect(
      screen.getByRole("button", { name: /MacBook Pro.*Let the hub update FleetFrog/ }),
    ).toBeVisible();
  } finally {
    await demo.close();
  }
});

test("[deterministic] container clean-up needs opt-in and a fresh review after turning it on", async ({
  browser,
  screen,
}) => {
  const demo = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.setViewport({ width: 1440, height: 960 });
    await browser.goto(demo.url + "/settings/agents");
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    const studio = "Clean up containers on Mac Studio · ";
    await button(studio + "On").click();
    await button("Turn off").click();
    await expect(button(studio + "Off")).toBeVisible();
    await expect(
      screen.getByRole("button", { name: /Clean up containers on (nas|homelab) ·/ }),
    ).toHaveCount(0);

    await browser.goto(demo.url + "/containers");
    await screen
      .getByRole("link", { name: /Mac Studio.*containers/ })
      .first()
      .click();
    await button("Clean up").click();
    const turnOn = button("Turn on “Clean up containers” on Mac Studio");
    await turnOn.click();
    await expect(screen.getByText(/deleted volume.s data is gone for good/)).toBeVisible();
    await expect(button("Cancel")).toBeFocused();
    await browser.keyboard.press("Enter");
    await expect(turnOn).toBeFocused();
    await browser.keyboard.press("Enter");
    await button("Turn on").click();
    await expect(screen.getByText("Reopen Clean up to include Mac Studio.")).toBeVisible();
    await expect(screen.getByRole("checkbox", { name: /Unused networks/ })).toHaveCount(0);
    await browser.keyboard.press("Escape");
    await button("Clean up").click();
    await expect(screen.getByRole("checkbox", { name: /Unused networks/ })).toBeVisible();
    await browser.goto(demo.url + "/settings/agents");
    await expect(button(studio + "On")).toBeVisible();
  } finally {
    await demo.close();
  }
});
