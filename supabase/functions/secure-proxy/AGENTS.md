# Proxy write contract

- Profile write bodies must pass strict method-specific schemas before forwarding; only creation accepts an id and only full_name is editable, so server-owned history dates cannot be supplied through the proxy.