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

WORKDIR /var/www/html
