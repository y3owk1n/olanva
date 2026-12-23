# WordPress forms

Counts a form of Contact Form 7, Gravity Forms, WPForms or Elementor once your site says it was sent. A rule on the button would count one with a mistake in it, or one taken for spam, and tell your ad tools it was a lead.

The email and phone in it go with the lead, only for a visitor who allows an id. Nothing else in the form is read.

> **How far it's tested:** Contact Form 7 and Gravity Forms by their docs. WPForms and Elementor document no such event, so theirs are from their own scripts. Not tried on a live WordPress site yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## WordPress forms

Counts each form sent with Contact Form 7, Gravity Forms, WPForms or Elementor.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |

**Setting it up**

1. It counts a form once your site says it was sent, so one with a mistake in it or taken for spam isn't a lead.
2. The form has to send without the page loading again, which each of these plugins calls AJAX. For Gravity Forms, turn it on where the form is placed. A form that opens a thank you page instead can be counted by that page, under Tracking.
3. If you count forms under Tracking too, take that one off, or each counts twice.

## Its code

In [`src`](src): `index.ts` and `part.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
