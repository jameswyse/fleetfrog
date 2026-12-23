const button = document.querySelector("button");

button.addEventListener("click", () => {
  const night = document.documentElement.classList.toggle("night");

  button.setAttribute("aria-pressed", String(night));
});
