@AGENTS.md

# Design rules for screen work

Follow these rules for every new or changed screen.

## Before you design

1. Load the `ui-ux-pro-max` skill.
2. Read the `design-system/` folder and the bank transactions screen (`src/components/v2/bankTransactions/`). Follow them.
3. Do not invent new colours, fonts or spacing. Use the existing tokens and components.

## The standard

- The screen must look like a product that people pay for: as clean as Linear, Mercury or the Stripe dashboard.
- Each screen has one clear main action.
- The screen is clean and aligned. A dashboard uses the full width and is full of real information, with more behind clicks (Saurabh, 30 Nov). Other screens can be calmer.
- Numbers are easy to scan.

## Design pass after each screen

Do this before you start the next screen.

1. Take screenshots at 1440 px and 390 px wide.
2. Examine the screenshots against this checklist:
   - Hierarchy: the most important item is clear in 3 seconds.
   - Spacing: all gaps use one spacing scale. No gap is too small or uneven.
   - Alignment: columns and cards line up.
   - Typography: a maximum of 3 text sizes and 2 font weights on each screen.
   - Colour: colour shows a meaning (status or action) only. Do not use colour as decoration.
   - Consistency: buttons, cards and badges are the same as on the bank transactions screen.
   - States: the loading, empty and error states are designed. They are not blank.
   - Words: labels are short and plain. No jargon.
   - Accessibility: contrast is a minimum of 4.5:1. The keyboard can reach every action. Tap targets are a minimum of 44 px.
3. Correct every problem. Then take the screenshots again.

Do a minimum of two rounds for each screen. In the report, show the screenshots from before and after, and list what each round corrected.
