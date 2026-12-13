# AI notes

AI mistakes that were caught: what was wrong, how it was caught, what fixed it.

## zsh loop assumed 0-based arrays

While creating the GitHub issues for spec 0, a zsh loop assumed 0-based arrays (zsh arrays are 1-based), so every issue got the next issue's body. Caught by listing each issue's title against the first line of its body. Fixed by re-applying the correct bodies.
