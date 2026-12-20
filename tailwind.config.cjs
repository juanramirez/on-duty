// Same theme as the one the page used to declare for the Tailwind CDN script (web/index.html, web/story.html)
module.exports = {
    content: ['./web/index.html', './web/story.html'],
    theme: {
        extend: {
            colors: {
                ink: '#1f2933',
                line: '#d8dee7',
                mist: '#f6f8fb',
                accent: '#b91c1c',
                coral: '#c2410c'
            }
        }
    }
};
