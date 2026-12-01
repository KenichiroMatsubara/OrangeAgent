# A Contact only receives

A Contact is someone the Account reaches: a message on LINE, Discord, or email, or an invitation to an event on the Account's calendar. It never signs in and does nothing in OrangeAgent, so the Contact Page, its single-use invitations, the links a Contact opened to tie its own LINE account, the Google sign-in a Contact was bound to, the attendance a Contact answered, and the Recipient Snapshot that page read are removed, and migration 0068 drops their tables with their rows. The Account ties a LINE Destination to a Contact itself on 連絡先, and the guests an organizer's mail registers are still recorded by the run that reads it.

This reverses ADR 0155 and the part of ADR 0139 that kept a link-based page; the roster's former name, which carried a person who signed in and answered, goes with it from every table, column, index, and constraint.
