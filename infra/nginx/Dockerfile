FROM nginx:alpine
# The image renders templates/*.template into conf.d at start; only AUTH_RATE_* is substituted.
ENV NGINX_ENVSUBST_FILTER=^AUTH_RATE_ \
    AUTH_RATE_LIMIT=10r/m
COPY conf.d/nginx.conf /etc/nginx/templates/default.conf.template
EXPOSE 80
