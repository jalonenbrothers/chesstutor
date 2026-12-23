FROM php:8.2-apache

# MySQL support for the LAMP stack (cURL ships with the base image; it is
# required by src/OpenRouterClient.php). The tutor layer deliberately has NO
# mbstring dependency — its Unicode limits use one shared character+byte
# policy implemented with strlen/preg (see src/Tutor/TutorContextValidator.php
# and public/js/tutor/TeachingContext.js) — so the suite runs unchanged even
# on runtimes without that extension. CI validates the PHP suite and the API
# smoke inside this exact image.
RUN docker-php-ext-install pdo pdo_mysql

# Required to process the root .htaccess (routing everything into public/).
RUN a2enmod rewrite

# Governance store (session signing secret, quota buckets, concurrency
# leases, BudgetLedger counters) M4.3.2.1 P1-A: pre-create the directory
# owned by the Apache PHP user, so the named compose volume inherits usable
# ownership on first use. Losing this store resets daily budgets inside the
# same day — that is not 'harmless' for spending governance.
RUN mkdir -p /var/tmp/chesstutor-quota && chown www-data:www-data /var/tmp/chesstutor-quota && chmod 0770 /var/tmp/chesstutor-quota

WORKDIR /var/www/html
