---
section: Fixes
upgrade: false
---
A dashboard's More menu takes the keyboard on a wide screen. Its first items, Comments and Share, show only when the header has no room for them. Opening the menu tried to focus a hidden item, so the focus stayed on the button and the arrow keys did nothing. Menus now start on the first item shown and skip the hidden ones.
